import { describe, expect, it } from "vitest";
import { ocrLinesToText } from "../src/shared/ocr-text";
import type { OcrLine } from "../src/shared/ocr";

function line(text: string, left: number, top: number, right: number, bottom: number, score = 0.99): OcrLine {
  return { text, score, poly: [[left, top], [right, top], [right, bottom], [left, bottom]] };
}

describe("OCR text reconstruction", () => {
  it("rebuilds wrapped paragraphs, headings and CJK lines from page-like OCR geometry", () => {
    const lines: OcrLine[] = [
      line("Quarterly Report", 43, 38, 348, 77),
      line("The quick brown fox jumps over the lazy dog. Revenue increased by", 43, 95, 669, 120),
      line("18% compared to last year, driven by strong demand in overseas", 41, 127, 639, 150),
      line("markets.", 41, 159, 127, 181),
      line("人工智能正在改变我们的生活方式。", 43, 204, 366, 231)
    ];
    expect(ocrLinesToText(lines)).toBe(
      "Quarterly Report\n\n"
      + "The quick brown fox jumps over the lazy dog. Revenue increased by 18% compared to last year, driven by strong demand in overseas markets.\n\n"
      + "人工智能正在改变我们的生活方式。"
    );
  });

  it("joins wrapped Chinese lines without inserting spaces", () => {
    const text = ocrLinesToText([
      line("人工智能正在改变", 10, 10, 110, 30),
      line("我们的生活方式。", 10, 32, 110, 52)
    ]);
    expect(text).toBe("人工智能正在改变我们的生活方式。");
  });

  it("joins a word split by a line-end hyphen", () => {
    const text = ocrLinesToText([
      line("The transla-", 10, 10, 130, 30),
      line("tion works well for everyone.", 10, 32, 220, 52)
    ]);
    expect(text).toBe("The translation works well for everyone.");
  });

  it("orders unordered input by rows and merges fragments on the same row", () => {
    const text = ocrLinesToText([
      line("42", 200, 10, 230, 30),
      line("Second line of text", 10, 90, 200, 110),
      line("Total", 10, 10, 50, 30)
    ]);
    expect(text).toBe("Total 42\n\nSecond line of text");
  });

  it("keeps short continuation lines ending with a comma in the same paragraph", () => {
    const text = ocrLinesToText([
      line("This is a long first line that nearly reaches the right edge,", 10, 10, 500, 30),
      line("and continues here.", 10, 32, 200, 52)
    ]);
    expect(text).toBe("This is a long first line that nearly reaches the right edge, and continues here.");
  });

  it("ignores low-confidence, malformed and symbol-only lines", () => {
    const text = ocrLinesToText([
      line("Kept text", 10, 10, 120, 30),
      line("uncertain", 10, 40, 120, 60, 0.2),
      line("...", 10, 70, 30, 90),
      { text: "broken", score: 0.99, poly: [[0, 0], [10, 10]] }
    ]);
    expect(text).toBe("Kept text");
    expect(ocrLinesToText([])).toBe("");
  });
});
