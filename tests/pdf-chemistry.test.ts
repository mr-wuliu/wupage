import { describe, expect, it } from "vitest";
import { preparePdfDocument, preparePdfTranslation } from "../src/pdf/document";
import { protectPdfMath } from "../src/pdf/math";
import { extractTextBlocks, normalizePdfTextItems, type PdfTextItemLike } from "../src/pdf/model";
import { filterVisiblePdfText, type PdfGlyphPosition } from "../src/pdf/visibility";

function item(str: string, x: number, y = 100, height = 10, width = str.length * 5): PdfTextItemLike {
  return { str, transform: [height, 0, 0, height, x, y], height, width, fontFamily: "serif" };
}

describe("PDF chemistry", () => {
  it("protects the full molecule across a lowered run, a symbol font and ordinary prose", () => {
    const [block] = extractTextBlocks([
      item("Cleaving CH", 10), item("3", 65, 98, 6, 3), item("O", 68),
      { ...item("–", 73), fontName: "Symbol" }, item("NO forms CH2O, then CH2O.", 78)
    ], 1);
    expect(block.formulas?.map(f => f.text)).toEqual(["CH3O–NO", "CH2O", "CH2O"]);
    const input = preparePdfTranslation(block, new Map());
    expect(input.text).toBe("Cleaving ⟪WUPAGE0⟫ forms ⟪WUPAGE1⟫, then ⟪WUPAGE2⟫.");
    const translated = "先生成⟪WUPAGE1⟫，再由⟪WUPAGE0⟫生成⟪WUPAGE2⟫。";
    expect(input.restore(translated)).toBe(translated);
    expect(() => input.restore(translated.replace("⟪WUPAGE1⟫", ""))).toThrow();
  });

  it("uses the original glyph positions for scripts hidden inside a justified PDF.js item", () => {
    const ops = { setFont: 1, setTextMatrix: 2, showText: 3, setLeadingMoveText: 4, nextLine: 5 };
    const draw = (text: string) => [...text].map(unicode => ({ unicode, width: 500 }));
    const matrix = (height: number, x: number, y: number) => [new Float32Array([height, 0, 0, height, x, y])];
    const operators = {
      fnArray: [1, 2, 4, 5, 3, 2, 3, 2, 3],
      argsArray: [["font", 1], matrix(10, 20, 120), [0, -1], [],
        [[...draw("Gas"), -900, ...draw("CH")]], matrix(6, 54, 98), [draw("3")],
        matrix(10, 57, 100), [[...draw("O,"), -300, ...draw("then")]]]
    };
    const source = item("Gas CH3O, then", 20, 100, 10, 70);
    const positions = new Map<PdfTextItemLike, PdfGlyphPosition[]>();
    const visible = filterVisiblePdfText([source], operators, ops, undefined, undefined, positions);
    expect(positions.get(source)?.[5]).toEqual({ x: 54, y: 98, width: 3, height: 6 });
    const viewport = { height: 400, transform: [2, 0, 0, -2, -20, 380] };
    const items = normalizePdfTextItems(visible.map(t => ({ ...t, glyphs: positions.get(t) })), viewport);
    const [block] = extractTextBlocks(items, 1);
    expect(block.text).toBe("Gas ⟪WUPAGE0⟫, then");
    const formula = block.formulas![0];
    expect(formula).toMatchObject({ text: "CH3O", baselineY: 220, fontSize: 20 });
    expect(formula.x).toBeCloseTo(67.5);
    expect(formula.x + formula.width).toBeCloseTo(104.5);
    expect(formula.y).toBeLessThan(216);
  });

  it("isolates site labels, charges, parenthesized groups and multiple indices from sentence punctuation", () => {
    const { formulas } = protectPdfMath([
      item("Compare η", 20), item("1", 65, 104, 6, 3), item("-C–η", 68), item("1", 88, 104, 6, 3),
      item("-O, γ-Al2O3, CH3OH*, Ca(OH)2, Fe³⁺ and SO₄²⁻.", 91)
    ]);
    expect(formulas.map(f => f.text)).toEqual(["η1-C–η1-O", "γ-Al2O3", "CH3OH*", "Ca(OH)2", "Fe³⁺", "SO₄²⁻"]);
    expect(formulas[0].y + formulas[0].height).toBeGreaterThan(108);
  });

  it("limits a word subscript to its lowered glyphs even when the rest of the sentence shares its item", () => {
    const tail = item("ads, then compare.", 70, 98, 6);
    tail.glyphs = [...tail.str.replaceAll(" ", "")].map((_, i) => ({
      x: 70 + i * 5, width: 5, y: i < 3 ? 98 : 100, height: i < 3 ? 6 : 10
    }));
    const [block] = extractTextBlocks([item("We measure E", 10), tail], 1);
    expect(block.text).toBe("We measure ⟪WUPAGE0⟫, then compare.");
    expect(block.formulas?.[0]).toMatchObject({ text: "Eads", baselineY: 100, width: 20.5 });
  });

  it("keeps a catalyst ranking intact when comparison glyphs look like letters", () => {
    const [block] = extractTextBlocks([
      { ...item("Compare Al2O3", 10), fontFace: "body" },
      { ...item("N", 78), fontFace: "symbols" },
      { ...item("Pd/AC and SiO2.", 86), fontFace: "body" }
    ], 1);
    expect(block.formulas?.map(f => f.text)).toEqual(["Al2O3", "N", "Pd/AC", "SiO2"]);
    expect(block.text).toBe("Compare ⟪WUPAGE0⟫ ⟪WUPAGE1⟫ ⟪WUPAGE2⟫ and ⟪WUPAGE3⟫.");
  });

  it("retains a second subscript level and brackets drawn after the enclosed equation", () => {
    const blocks = extractTextBlocks([
      item("ΔE", 20), item("a", 30, 98, 7), item("¼", 38), item("ΔE", 45),
      item("AB", 55, 93, 7), item("−", 68), item("ΔE", 76), item("adsorbate", 86, 98, 7),
      item("ð", 72), item("Þ", 133), item("ð", 200), item("11", 205), item("Þ", 215),
      item("The next line.", 20, 80)
    ], 1);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ preserveOriginal: true, translatable: false });
    expect(blocks[0].text).toContain("adsorbateðÞð11Þ");
    expect(blocks[1]).toMatchObject({ text: "The next line.", translatable: true });
  });

  it("keeps whole reaction displays, numbering and radical dots apart from neighboring columns", () => {
    const blocks = extractTextBlocks([
      item("The reaction is", 20, 120),
      item("CH3OH", 20), item("⇌", 46), item("CH3O", 52), item("•", 72), item("þ H", 78), item("•", 93),
      item("ð", 220), item("3", 225), item("Þ", 230),
      item("The next column continues.", 260),
      item("Another sentence follows.", 20, 80)
    ], 1);
    expect(blocks.filter(b => b.preserveOriginal).map(b => b.text)).toEqual(["CH3OH⇌CH3O•þH•ð3Þ"]);
    expect(blocks.filter(b => b.translatable).map(b => b.text)).toEqual([
      "The reaction is", "The next column continues.", "Another sentence follows."
    ]);
  });

  it("leaves an inline reaction surrounded by translatable text and keeps table cells independent", () => {
    const [block] = extractTextBlocks([item("The reaction CH3O ⇌ CH2O + H is reversible.", 20)], 1);
    expect(block.text).toBe("The reaction ⟪WUPAGE0⟫ is reversible.");
    expect(block.formulas?.[0].text).toBe("CH3O ⇌ CH2O + H");
    const { formulas } = protectPdfMath([
      { ...item("CH", 20), tableCell: { x: 10, y: 96, width: 20, height: 16 } },
      { ...item("3O", 30), tableCell: { x: 30, y: 96, width: 20, height: 16 } }
    ]);
    expect(formulas.some(f => f.text === "CH3O")).toBe(false);
  });

  it("protects plain species learned from adsorbates without translating them as ordinary words", () => {
    const blocks = extractTextBlocks([item("NO and CO react.", 20), item("NO* and CO* adsorb.", 20, 70)], 1);
    const page = { blocks, sourceText: "", width: 400, height: 500 };
    const { abbreviations } = preparePdfDocument([page], "test.pdf");
    const input = preparePdfTranslation(blocks[0], abbreviations);
    expect(input.text).toBe("⟪WUPAGE0⟫ and ⟪WUPAGE1⟫ react.");
    expect(input.restore("⟪WUPAGE1⟫与⟪WUPAGE0⟫反应。")).toBe("CO与NO反应。");
  });

  it("leaves prose, software versions, citations and section numbers alone", () => {
    const text = "NO DATA. See Appendix B2, Table 3, ISO 9001, UTF-8, C++ and PDF2 readers [7].";
    const [block] = extractTextBlocks([item(text, 20)], 1);
    expect(block.formulas).toBeUndefined();
    expect(block.text).toBe(text);
    expect(preparePdfTranslation(block, new Map()).text).toContain("NO DATA.");
  });
});
