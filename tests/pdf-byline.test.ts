import { describe, expect, it } from "vitest";
import { extractTextBlocks, type PdfTextItemLike } from "../src/pdf/model";
import { preparePdfPageTranslations } from "../src/pdf/paragraph-flow";

function run(str: string, x: number, y: number, width: number, height: number, fontName = "Serif"): PdfTextItemLike {
  return { str, transform: [height, 0, 0, height, x, y], width, height, fontName, fontFamily: "serif" };
}

describe("PDF author and affiliation layout", () => {
  it("keeps both title lines together, preserves raised symbols and translates each address separately", () => {
    const items = [
      run("The relationship between learning", 38, 617, 297, 13.4),
      run("and performance", 38, 600, 119, 13.4),
      run("Avery", 38, 580, 29, 10.6), run("Jones", 70, 580, 28, 10.6),
      run("a", 100, 584, 4, 7), run("∗", 114, 585, 4, 7.4, "Symbol"), run(",", 119, 580, 3, 10.6),
      run("Alex Rivera", 125, 580, 59, 10.6), run("b", 186, 584, 4, 7),
      run("Dana Chen", 38, 567, 55, 10.6), run("a", 95, 571, 4, 7),
      run("a", 38, 557, 2, 4.5), run("North University, City", 42, 555, 90, 6.4, "Serif-Italic"),
      run("b", 38, 548, 2, 4.5), run("HU", 42, 546, 9, 6.4, "Serif-Italic"),
      run("College, City", 54, 546, 50, 6.4, "Serif-Italic"),
      run("Abstract", 38, 519, 52, 9)
    ];
    const blocks = extractTextBlocks(items, 1);
    expect(blocks[0].lines).toHaveLength(2);
    expect(blocks.slice(1, 3).map(block => block.translatable)).toEqual([false, false]);
    expect(blocks[1].text).toContain("Avery Jones");
    expect(blocks[2].text).toContain("Dana Chen");
    const crop = blocks[1].lines[0].sourceBounds!;
    expect(crop.y + crop.height).toBeGreaterThan(591);
    expect(crop.x + crop.width).toBeGreaterThanOrEqual(190);
    expect(blocks.filter(block => block.preserveOriginal).slice(2).map(block => block.text)).toEqual(["a", "b"]);
    const inputs = preparePdfPageTranslations({ blocks, height: 800 }, new Map());
    expect([...inputs.values()].map(input => input.text)).toEqual([
      "The relationship between learning and performance", "North University, City", "HU College, City", "Abstract"
    ]);
  });

  it.each([
    ["Alex Rivera", "1", "1", 1, true],
    ["Alex Rivera", "1", "2", 1, false],
    ["An ordinary footnote", "1", "1", 1, false],
    ["We studied AI", "1", "1", 1, false],
    ["Alex Rivera", "1", "1", 3, false]
  ] as const)("checks the surrounding evidence for %s, %s/%s on page %i", (name, key, label, page, preserved) => {
    const blocks = extractTextBlocks([
      run("Section title", 30, 600, 150, 14),
      run(name, 30, 582, 95, 11), run(key, 126, 586, 4, 7),
      run(label, 30, 571, 3, 5), run("City Institute", 35, 568, 80, 8)
    ], page);
    const text = blocks.find(block => block.text.includes(name))!;
    expect(text.translatable).toBe(!preserved);
  });
});
