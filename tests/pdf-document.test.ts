import { describe, expect, it } from "vitest";
import { preparePdfDocument, preparePdfTranslation, pdfPageTranslationContext, type PdfDocumentPage } from "../src/pdf/document";
import { extractTextBlocks, type PdfTextBlock } from "../src/pdf/model";
import { preparePdfDocumentTranslations } from "../src/pdf/paragraph-flow";

function block(text: string, x: number, y: number, bold = false): PdfTextBlock {
  return { id: `${x}-${y}`, text, translatable: true, fontFamily: "serif", fontWeight: bold ? 700 : 400, fontSize: 10,
    lines: [{ text, x, baselineY: y, width: 200, height: 10 }] };
}
function page(blocks: PdfTextBlock[], sourceText = blocks.map((block) => block.text).join(" ")): PdfDocumentPage {
  return { width: 600, height: 800, blocks, sourceText };
}

describe("academic PDF document boundaries", () => {
  it("protects complete bracketed citations so their punctuation cannot be dropped", () => {
    const source = block("PaliGemma [5] uses flow matching [32, 28] and expert routing [45, 25, 12–16].", 40, 500);
    const input = preparePdfTranslation(source, new Map());
    expect(input.text).toBe("PaliGemma ⟪WUPAGE0⟫ uses flow matching ⟪WUPAGE1⟫ and expert routing ⟪WUPAGE2⟫.");
    expect(input.restore("PaliGemma ⟪WUPAGE0⟫使用流匹配⟪WUPAGE1⟫和专家路由⟪WUPAGE2⟫。"))
      .toBe("PaliGemma [5]使用流匹配[32, 28]和专家路由[45, 25, 12–16]。");
  });

  it("uses the source title and abstract rather than author metadata as translation context", () => {
    const title = { ...block("⟪WUPAGE0⟫: A Vision-Language-Action Flow Model", 40, 730), fontSize: 18,
      formulas: [{ placeholder: "⟪WUPAGE0⟫", text: "π0", x: 40, y: 730, width: 10, height: 18,
        baselineY: 730, fontSize: 18, display: false }] };
    const authors = block("Alice Author, Bob Contributor, Carol Researcher", 40, 680);
    authors.lines = Array.from({ length: 3 }, () => authors.lines[0]);
    const abstract = block("Abstract — We learn robot control with a flow matching model.", 40, 500);
    const document = preparePdfDocument([page([title, authors, abstract])], "paper.pdf");
    expect(document.context).toContain("Academic document: π0: A Vision-Language-Action Flow Model");
    expect(document.context).toContain("Document overview (source material): Abstract — We learn robot control");
    expect(document.context).not.toContain("Alice Author");
    expect(document.context).not.toContain("⟪WUPAGE0⟫");
  });

  it("preserves a run-in heading's format markers while protecting numeric literals", () => {
    const paragraph = { ...block("Step 1. The noisy action is mapped to an embedding.", 20, 100), boldPrefix: "Step 1." };
    const input = preparePdfTranslation(paragraph, new Map([["VLA", "vision language action"]]));
    expect(input.text).toBe("⟪WUPAGEOPEN0⟫Step ⟪WUPAGE0⟫.⟪WUPAGECLOSE0⟫ The noisy action is mapped to an embedding.");
    const result = input.restore("⟪WUPAGEOPEN0⟫步骤 ⟪WUPAGE0⟫。⟪WUPAGECLOSE0⟫带噪动作被映射到嵌入。");
    expect(result).toBe("⟪WUPAGEOPEN0⟫步骤 1。⟪WUPAGECLOSE0⟫带噪动作被映射到嵌入。");
    expect(() => input.restore("步骤 ⟪WUPAGE0⟫。带噪动作被映射到嵌入。")).toThrow("文字格式");
    expect(() => input.restore("⟪WUPAGECLOSE0⟫步骤 ⟪WUPAGE0⟫。⟪WUPAGEOPEN0⟫带噪动作被映射到嵌入。")).toThrow("文字格式");
  });

  it("preserves a right-column bibliography and its continuation without skipping the left-column discussion", () => {
    const discussion = block("Discussion of these findings continues here.", 40, 300);
    const pages = [page([discussion, block("References", 330, 500, true),
      block("1 Smith J. A study of measurements. Journal 2018; 2: 10-20.", 330, 480),
      block("2 Jones A. Another study. Journal 2019; 3: 20-30.", 330, 450)]),
    page([block("3 Brown B. Further observations. Journal 2020; 4: 1-9.", 40, 650),
      block("Appendix", 40, 500, true), block("This appendix must still be translated.", 40, 470)])];
    preparePdfDocument(pages, "paper.pdf");
    expect(discussion.translatable).toBe(true);
    expect(pages[0].blocks[1].translatable).toBe(true);
    expect(pages[0].blocks.slice(2).every((block) => block.role === "reference" && !block.translatable)).toBe(true);
    expect(pages[1].blocks[0].role).toBe("reference");
    expect(pages[1].blocks.slice(1).every((block) => block.translatable)).toBe(true);
  });

  it("handles a bibliography that starts in the left column and continues at the top of the right", () => {
    const pages = [page([block("Body text above the reference section.", 40, 700), block("Bibliography", 40, 300, true),
      block("[1] Smith J. First paper. 2020.", 40, 270), block("[2] Brown K. Second paper. 2021.", 330, 700)])];
    preparePdfDocument(pages, "paper.pdf");
    expect(pages[0].blocks.map((block) => block.translatable)).toEqual([true, true, false, false]);
  });

  it("keeps detached reference numbers with the entries on their baseline", () => {
    const item = (str: string, x: number, y: number, width: number, height = 8) => ({
      str, width, height, transform: [height, 0, 0, height, x, y], fontFamily: "serif"
    });
    const blocks = extractTextBlocks([
      item("References", 40, 500, 55, 10),
      item("1.", 40, 489, 6), item("Smith J. First study.", 57, 489, 170),
      item("Journal 2020; 2: 10–20.", 57, 478, 130),
      item("2.", 40, 467, 6), item("Jones A. Second study. 2021.", 57, 467, 180)
    ], 1);
    preparePdfDocument([page(blocks)], "paper.pdf");
    expect(blocks.map(entry => entry.text)).toEqual([
      "References", "1. Smith J. First study.", "Journal 2020; 2: 10–20.", "2. Jones A. Second study. 2021."
    ]);
    expect(blocks.map(entry => entry.translatable)).toEqual([true, false, false, false]);
    expect(blocks[1].lines[0]).toMatchObject({ x: 40, baselineY: 489 });
  });

  it("ends at a joined heading in the right column without dropping left-column references", () => {
    const heading = block("References", 40, 500);
    heading.lines[0].width = 55;
    const left = block("1. Smith J. First study. 2020.", 40, 130);
    left.lines[0].width = 255;
    const right = block("2. Jones A. Another study. 2021.", 306, 690);
    const acknowledgements = block("Acknowledgements This work was supported by the national research foundation.", 306, 146);
    acknowledgements.lines = [
      { ...acknowledgements.lines[0], text: "Acknowledgements", width: 94 },
      { ...acknowledgements.lines[0], text: "This work was supported by the national research foundation.", baselineY: 135, width: 252 }
    ];
    const continuation = block("Author contributions", 40, 700);
    preparePdfDocument([page([heading, left, right, acknowledgements]), page([continuation])], "paper.pdf");
    expect([left, right].map(entry => entry.role)).toEqual(["reference", "reference"]);
    expect(acknowledgements.translatable).toBe(true);
    expect(continuation.translatable).toBe(true);
  });

  it("ends reference preservation at a heading centered within the left column", () => {
    const appendix = block("APPENDIX", 150, 440);
    appendix.lines[0].width = 45;
    const bibliography = page([block("References", 330, 700), block("[1] Smith J. First paper. 2020.", 330, 670)]);
    const continuation = page([
      block("[2] Brown K. Second paper. 2021.", 50, 700), appendix,
      block("A. Contributions The authors contributed to the following areas.", 50, 420),
      block("B. Model Architecture Details We add an input for the state", 50, 120),
      block("vector and action vectors, followed by a smaller action expert.", 330, 730),
    ]);
    continuation.blocks[2].lines.push({ ...continuation.blocks[2].lines[0], baselineY: 408 });
    const referenceFragment = block("A justified reference fragment", 235, 680);
    referenceFragment.lines[0].width = 65;
    continuation.blocks.splice(1, 0, referenceFragment);
    preparePdfDocument([bibliography, continuation], "paper.pdf");
    expect(continuation.blocks[0].role).toBe("reference");
    expect(referenceFragment.role).toBe("reference");
    expect(continuation.blocks.slice(2).every((entry) => entry.translatable && !entry.preserveOriginal)).toBe(true);
  });

  it("recognizes author-year entries while leaving a normal use of the word references alone", () => {
    const pages = [page([block("The references in this argument need careful interpretation.", 40, 700),
      block("References", 40, 500, true), block("Smith, J. (2020). First study.", 40, 470), block("Brown, A. (2021). Second study.", 40, 440)])];
    preparePdfDocument(pages, "paper.pdf");
    expect(pages[0].blocks[0].translatable).toBe(true);
    expect(pages[0].blocks.slice(2).every((block) => block.preserveOriginal)).toBe(true);
    const ordinary = page([block("References", 40, 500), block("A normal paragraph without bibliographic entries.", 40, 470)]);
    preparePdfDocument([ordinary], "manual.pdf");
    expect(ordinary.blocks.every((block) => block.translatable)).toBe(true);
  });

  it("does not activate bibliography preservation from a contents entry, and accepts a single reference", () => {
    const title = block("References", 40, 600); title.tocPart = "title";
    const pages = [page([title, block("1 Introduction", 40, 570), block("2 Methods", 40, 550)]),
      page([block("This ordinary chapter must be translated.", 40, 650)])];
    preparePdfDocument(pages, "book.pdf");
    expect(pages.flatMap((page) => page.blocks).every((block) => block.translatable)).toBe(true);
    const single = page([block("References", 40, 600, true), block("1 Smith J. A study. Journal 2020; 2: 1-5.", 40, 570)]);
    preparePdfDocument([single], "short-paper.pdf");
    expect(single.blocks[1].role).toBe("reference");
  });

  it("keeps a multi-page contents list with detached page numbers and stops each chapter's bibliography", () => {
    const contents = page([block("Contents", 240, 720), block("References", 50, 650), block("12", 500, 650),
      block("2. Origins", 50, 630), block("15", 500, 630), block("Smith, J. (2020). Foreword", 50, 610)]);
    const moreContents = page([block("3. Evidence", 50, 690), block("25", 500, 690),
      block("References", 50, 650), block("32", 500, 650)]);
    const opening = page([block("CHAPTER 1", 250, 680), block("The text of the first chapter.", 40, 510)]);
    const bibliography = () => page([block("References", 180, 650, true), block("Blair, Gwenda. 2000. A book.", 40, 610)]);
    const continuation = page([block("A wrapped journal title and page range.", 40, 650)]);
    const next = page([block("Chapter 2", 260, 685), block("Methods", 40, 640), block("The second chapter starts here.", 40, 600)]);
    const part = page([block("PART II", 235, 600), block("New subjects", 140, 500)]);
    const credits = page([block("About the Editors and Contributors", 100, 650), block("The editors study modern literature.", 40, 550)]);
    const lists = [bibliography(), bibliography(), bibliography()];
    preparePdfDocument([contents, moreContents, opening, lists[0], continuation, page([]), next, lists[1], part, lists[2], credits], "book.pdf");
    expect([contents, moreContents, opening, next, part, credits].flatMap(p => p.blocks).every(b => b.translatable)).toBe(true);
    expect(lists.every(p => p.blocks[1].role === "reference")).toBe(true);
    expect(continuation.blocks[0].role).toBe("reference");
  });

  it("does not count numbered section titles as bibliography entries", () => {
    const contents = page([block("References", 40, 650), block("2. Introduction", 40, 630),
      block("3 Experimental design", 40, 610)]);
    preparePdfDocument([contents], "contents.pdf");
    expect(contents.blocks.every(b => b.translatable)).toBe(true);
  });

  it("separates a right-column list from a spanning note, preceding sections and floating captions", () => {
    const note = block("Note. This note spans a table above both columns, not the right column alone.", 85, 670);
    note.lines[0].width = 416;
    note.lines.push({ ...note.lines[0], baselineY: 658 });
    const discussion = block("Our contributions to the study are described here.", 45, 535);
    const thanks = block("Acknowledgments", 40, 320, true);
    const data = block("The supporting data are available.", 45, 90);
    const first = block("Ng, H. (2022). Rare findings. ABC=Accidental Bibliography Context.", 310, 530);
    const journal = block("Proceedings of a conference, 12(2), 34–56.", 320, 515);
    const caption = block("Fig. B.1. Estimates of performance.", 40, 560);
    const next = block("García, A. (2023). A second article.", 40, 520);
    const last = block("Cho, B. (2024). A third article.", 310, 520);
    // PDF object order interleaves the columns.
    const pages = [page([note, block("References", 310, 555, true), discussion, first, thanks, journal, data]),
      page([last, caption, next])];
    const context = preparePdfDocument(pages, "columns.pdf");
    const plans = preparePdfDocumentTranslations(pages, context.abbreviations);
    const sent = plans.flatMap(plan => [...plan.inputs.values()].map(input => input.text));
    for (const entry of [first, journal, next, last]) {
      expect(entry).toMatchObject({ translatable: false, preserveOriginal: true, role: "reference" });
      expect(sent).not.toContain(entry.text);
    }
    for (const prose of [note, discussion, thanks, data, caption]) expect(sent).toContain(prose.text);
    expect(context.abbreviations.has("ABC")).toBe(false);
    expect(pdfPageTranslationContext(context, pages[0].blocks, pages[1].blocks)).not.toContain("Rare findings");
  });

  it.each(["8. R E F E R E N C E S", "Works Cited:", "Bibliographie", "参考文献：", "引用文献", "참고 문헌"])(
    "keeps %s separate from adjacent lines in the same font", heading => {
      const blocks = extractTextBlocks(["Concluding remarks.", heading, "王明. 数据分析方法[J]. 科学学报, 2022, 8(3): 17–20."].map((str, i) =>
        ({ str, transform: [10, 0, 0, 10, 40, 500 - 12 * i], width: 230, height: 10 })), 2);
      preparePdfDocument([page(blocks)], "study.pdf");
      expect(blocks.map(b => b.translatable)).toEqual([true, true, false]);
    });

  it("recognizes a cluster of entries without a heading and stops at a new typographic section", () => {
    const entries = ["[7] Li, A. Study. 2019.", "[8] Dubois, B. Report. 2020.", "[9] Garcia, C. Book. 2021."];
    const blocks = [block("Smith (2020) found a different result [1].", 40, 720),
      ...entries.map((text, i) => block(text, 40, 640 - i * 25)),
      { ...block("A Additional experiments", 40, 430, true), fontSize: 13 },
      block("Details of the follow-up study.", 40, 390)];
    preparePdfDocument([page(blocks)], "study.pdf");
    expect(blocks.map(b => b.translatable)).toEqual([true, false, false, false, true, true]);
  });

  it("does not infer a bibliography from dates, decimals, narrative citations or a lone DOI", () => {
    const blocks = [
      "22 August 2012", "30 August 2012", "5 September 2012",
      "4. LOS >6, PCCL ≤ 2092.89", "5. LOS >7, PCCL ≤ 2092.89", "6. LOS >8, PCCL ≤ 2092.89",
      "Smith (2019) identified a gap.", "Jones (2020) supported it.", "Brown (2021) disagreed.",
      "We started in 2021. Our protocol is available at https://doi.org/10.1234/abc."
    ].map((text, i) => block(text, 40, 700 - 14 * i));
    preparePdfDocument([page(blocks)], "study.pdf");
    expect(blocks.every(b => b.translatable)).toBe(true);
  });

  it("carries a section title across a page break but releases a titled appendix on the same page", () => {
    const pages = [page([block("References", 40, 45, true)]), page([
      block("1. Albert J. Some work. 2022.", 40, 720), block("Journal name and page range.", 52, 702),
      block("Appendix A. Supplementary Tables", 40, 530, true), block("Table entries follow.", 40, 500)
    ]), page([block("The appendix continues.", 40, 650)])];
    preparePdfDocument(pages, "study.pdf");
    expect(pages[1].blocks.map(b => b.translatable)).toEqual([false, false, true, true]);
    expect(pages[2].blocks[0].translatable).toBe(true);
  });

  it("uses document-defined acronyms in table cells and shared page context", () => {
    const pages = [page([block("PPV", 100, 500), block("NPV", 200, 500), block("RNN", 100, 470),
      block("The model predicts postoperative complications using routinely collected measurements.", 40, 700)],
    "PPV=positive predictive value. NPV=negative predictive value. RNN=recurrent neural network.")];
    const context = preparePdfDocument(pages, "Clinical prediction.pdf");
    expect(pages[0].blocks.slice(0, 3).every((block) => block.role === "identifier" && !block.translatable)).toBe(true);
    expect(context.abbreviations.get("PPV")).toBe("positive predictive value");
    expect(pdfPageTranslationContext(context, pages[0].blocks)).toContain("postoperative complications");
    const source = block("PPV was 0·90 at 24 hours (95% CI 0·87–0·94).", 40, 400);
    const input = preparePdfTranslation(source, context.abbreviations);
    expect(input.text).not.toContain("PPV");
    expect(input.text).not.toContain("0·90");
    expect(input.restore(input.text)).toBe(source.text);
    expect(() => input.restore(input.text.replace(/⟪WUPAGE\d+⟫/u, ""))).toThrow();
  });

  it("supplies adjacent prose as bounded context while excluding preserved references", () => {
    const current = block("The model follows the procedure introduced earlier in the document.", 40, 500);
    const previous = block("The previous page defines the procedure and its interpretation.", 40, 100);
    const reference = { ...block("[1] A bibliography entry that must not become prose context.", 40, 100), translatable: false };
    const document = preparePdfDocument([page([current])], "paper.pdf");
    const context = pdfPageTranslationContext(document, [current], [previous, reference]);
    expect(context).toContain("Adjacent page passages (context only; translate only the requested texts)");
    expect(context).toContain(previous.text);
    expect(context).not.toContain(reference.text);
  });

  it("protects panel letters without treating an ordinary sentence beginning with A as a panel", () => {
    const a = block("A Bleeding", 40, 600, true), b = block("B Mortality", 40, 400, true), c = block("C Renal failure", 40, 200, true);
    const ordinary = block("A prediction should retain its clinical meaning.", 330, 600);
    preparePdfDocument([page([a, b, c, ordinary])], "paper.pdf");
    const input = preparePdfTranslation(c, new Map());
    expect(input.text).toMatch(/^⟪WUPAGE\d+⟫ Renal failure$/u);
    expect(input.restore(input.text)).toBe("C Renal failure");
    expect(ordinary.role).toBeUndefined();
  });

  it("keeps chart keys separate, joins justified prose and repairs typographic word splits", () => {
    const item = (str: string, x: number, y: number, width: number, size = 10) => ({ str, transform: [size, 0, 0, size, x, y], width, height: size, fontFamily: "serif" });
    const blocks = extractTextBlocks([
      item("renal", 20, 700, 20), item("failure", 48, 700, 25), item("requiring treatment", 81, 700, 95),
      item("Clinical electronic records provide relevant information.", 20, 670, 220),
      item("These elec", 20, 650, 45), item("tronic records contain rele vant information.", 65, 650, 180),
      item("RNN", 300, 400, 20, 7), item("Clinical reference tool", 300, 391.6, 70, 7)
    ], 1);
    expect(blocks[0].text).toBe("renal failure requiring treatment");
    expect(blocks.find((block) => block.text.includes("These electronic"))?.text).toContain("relevant");
    expect(blocks.slice(-2).map((block) => block.text)).toEqual(["RNN", "Clinical reference tool"]);
  });

  it("keeps superscript citations inline and leaves sample counts protected inside translated table headings", () => {
    const item = (str: string, x: number, y: number, size: number, width: number) => ({ str, transform: [size, 0, 0, size, x, y], width, height: size, fontFamily: "serif", fontName: "Times-Roman" });
    const blocks = extractTextBlocks([item("A complete clinical sentence", 20, 700, 10, 120), item("12", 140, 703.5, 5, 5),
      item("continues after the citation.", 148, 700, 10, 120),
      item("Training (n=4180)", 20, 400, 7, 49), item("Test (n=464)", 80, 400, 7, 35)], 1);
    expect(blocks[0].text).toMatch(/sentence ⟪WUPAGE\d+⟫ continues/u);
    expect(blocks[0].formulas?.[0]).toMatchObject({ text: "12", display: false, fontSize: 10, baselineY: 700 });
    expect(blocks.filter((block) => block.translatable).some((block) => block.text.startsWith("Training"))).toBe(true);
    expect(blocks.filter((block) => block.translatable).some((block) => block.text.startsWith("Test"))).toBe(true);
  });

  it.each(["1−4", "5‐9", "10‑14", "15–17", "18-22"])("keeps a superscript reference range inline: %s", citation => {
    const item = (str: string, x: number, y: number, size: number, width: number) => ({ str,
      transform: [size, 0, 0, size, x, y], width, height: size, fontFamily: "serif", fontName: "Times-Roman" });
    const blocks = extractTextBlocks([
      item("The material affects groundwater resources.", 40, 600, 10, 210),
      item(citation, 250, 604, 6, 15),
      item("Further observations confirm these findings.", 40, 588, 10, 210)
    ], 1);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].lines).toHaveLength(2);
    expect(blocks[0].formulas?.[0]).toMatchObject({ text: citation, display: false, fontSize: 10, baselineY: 600 });
    expect(blocks[0].text).toContain("resources. ⟪WUPAGE0⟫ Further");
  });

  it("recognizes superscript references emitted as separate digits, a minus sign and spaces", () => {
    const item = (str: string, x: number, y: number, size: number, width: number) => ({ str,
      transform: [size, 0, 0, size, x, y], width, height: size, fontFamily: "serif", fontName: "Times-Roman" });
    const blocks = extractTextBlocks([
      item("The material affects groundwater resources.", 40, 600, 10, 210),
      item(" ", 250, 604, 6, 0), item("1", 250, 604, 6, 3),
      item("−", 253, 604, 6, 4), item("4", 257, 604, 6, 3), item(" ", 260, 604, 6, 0),
      item("Further observations confirm these findings.", 40, 588, 10, 210)
    ], 1);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].lines).toHaveLength(2);
    expect(blocks[0].formulas?.[0]).toMatchObject({ text: "1−4", display: false, fontSize: 10, baselineY: 600 });
  });
});
