// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { translateTextWithRecovery } from "../src/background/protected-translation";
import {
  clearTranslations, collectParagraphTextSegments, collectTextSegmentsProgressive, hideTranslations, invalidateStaleSegments,
  renderTranslations, restoreTranslations, setTranslationDisplayMode
} from "../src/content/dom";
import { layoutDisplay } from "./helpers/layout-display";

beforeEach(() => {
  vi.spyOn(window, "getComputedStyle").mockImplementation(element => ({
    display: layoutDisplay(element), visibility: "visible", opacity: "1", color: "rgb(0, 0, 0)"
  }) as CSSStyleDeclaration);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    width: 640, height: 40, top: 0, right: 640, bottom: 40, left: 0
  } as DOMRect);
});

afterEach(() => {
  clearTranslations();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("keeps each ScienceDirect formula together when prose changes word order", async () => {
  document.body.innerHTML = '<article><div class="u-margin-s-bottom">Breaking the CH<sub>3</sub>O–NO bond gives CH<sub>3</sub>O. '
    + 'CH<sub>3</sub>O then forms CH<sub>2</sub>O.</div></article>';
  const original = document.body.innerHTML;
  const subs = [...document.querySelectorAll("sub")];
  const segments = await collectTextSegmentsProgressive();
  expect(segments).toHaveLength(1);
  const [segment] = segments;
  const source = "Breaking the ⟪WUPAGE0⟫ bond gives ⟪WUPAGE1⟫. ⟪WUPAGE2⟫ then forms ⟪WUPAGE3⟫.";
  expect(segment.requestText).toBe(source);
  expect(segment.text).toBe(source);
  const text = "⟪WUPAGE1⟫来自⟪WUPAGE0⟫键的断裂。随后⟪WUPAGE2⟫生成⟪WUPAGE3⟫。";
  const expected = "CH<sub>3</sub>O来自CH<sub>3</sub>O–NO键的断裂。随后CH<sub>3</sub>O生成CH<sub>2</sub>O。";
  expect(renderTranslations([{ id: segment.id, text }])).toEqual([segment.id]);
  expect(document.querySelector(".wupage-translation")?.innerHTML).toBe(expected);
  setTranslationDisplayMode("replace");
  expect(segment.element.innerHTML).toBe(expected);
  expect(segment.element.querySelector("sub")).toBe(subs[1]);
  expect(invalidateStaleSegments()).toEqual([]);
  hideTranslations();
  expect(document.body.innerHTML).toBe(original);
  restoreTranslations("emphasis");
  expect(document.querySelector(".wupage-translation")?.innerHTML).toBe(expected);
  clearTranslations();
  expect(document.body.innerHTML).toBe(original);
  subs.forEach((node, index) => expect(document.querySelectorAll("sub")[index]).toBe(node));
});

it("retains multiple indices and charges inside their original formatting and link scopes", async () => {
  document.body.innerHTML = '<p>Compare <a class="anchor" href="#ions">SO<sub>4</sub><sup>2−</sup></a> with Fe<sup>3+</sup> and Al<sub>2</sub>O<sub>3</sub>.</p>';
  const [segment] = await collectTextSegmentsProgressive();
  expect(segment.requestText).toBe("Compare ⟪WUPAGEOPEN0⟫⟪WUPAGE0⟫⟪WUPAGECLOSE0⟫ with ⟪WUPAGE2⟫ and ⟪WUPAGE3⟫.");
  const text = "将⟪WUPAGEOPEN0⟫⟪WUPAGE0⟫⟪WUPAGECLOSE0⟫与⟪WUPAGE2⟫和⟪WUPAGE3⟫比较。";
  expect(renderTranslations([{ id: segment.id, text }])).toEqual([segment.id]);
  expect(document.querySelector(".wupage-translation")?.innerHTML).toBe(
    '将<a class="anchor" href="#ions">SO<sub>4</sub><sup>2−</sup></a>与Fe<sup>3+</sup>和Al<sub>2</sub>O<sub>3</sub>比较。');
});

it.each([
  "Ca(OH)<sub>2</sub>", "(NH<sub>4</sub>)<sub>2</sub>SO<sub>4</sub>",
  "<sup>13</sup>CH<sub>3</sub>OH", "CuSO<sub>4</sub>·5H<sub>2</sub>O"
])("protects %s as a single unit in paragraph translation", notation => {
  document.body.innerHTML = `<p>We analyzed ${notation}.</p>`;
  const [segment] = collectParagraphTextSegments(document.querySelector("p")!);
  expect(segment.requestText).toBe("We analyzed ⟪WUPAGE0⟫.");
  expect(renderTranslations([{ id: segment.id, text: "分析了⟪WUPAGE0⟫。" }], "replace")).toEqual([segment.id]);
  expect(segment.element.innerHTML).toBe(`分析了${notation}。`);
});

it("keeps citation links and ordinary formatted words outside the formula", async () => {
  document.body.innerHTML = '<p>See the 1<sup>st</sup> report<sup><a href="#ref">7</a></sup> on CO<sub>2</sub>-based methods.</p>';
  const [segment] = await collectTextSegmentsProgressive();
  expect(segment.requestText).toBe("See the 1⟪WUPAGEOPEN0⟫st⟪WUPAGECLOSE0⟫ report⟪WUPAGEOPEN1⟫⟪WUPAGEOPEN2⟫7⟪WUPAGECLOSE2⟫⟪WUPAGECLOSE1⟫ on ⟪WUPAGE0⟫-based methods.");
});

it("never sends isolated element symbols for translation when a provider loses the markers", async () => {
  document.body.innerHTML = "<p>The CH<sub>3</sub>O radicals form CH<sub>2</sub>O molecules.</p>";
  const [segment] = await collectTextSegmentsProgressive();
  const [text] = await translateTextWithRecovery({
    texts: [segment.requestText!], targetLang: "zh-CN", preservePlaceholders: true
  }, async request => {
    if (request.texts[0] === segment.requestText) return ["标记丢失"];
    expect(request.texts).toEqual(["The", "radicals form", "molecules."]);
    return ["这些", "自由基生成", "分子。"];
  });
  expect(renderTranslations([{ id: segment.id, text }])).toEqual([segment.id]);
  expect(document.querySelector(".wupage-translation")?.innerHTML).toBe("这些 CH<sub>3</sub>O 自由基生成 CH<sub>2</sub>O 分子。");
});

it("preserves formula markup in a paragraph that cannot use an inline plan", async () => {
  document.body.innerHTML = '<p>The CH<sub id="index">2</sub>O molecule <span hidden>hidden prose</span> contains oxygen.</p>';
  const original = document.body.innerHTML;
  const [segment] = await collectTextSegmentsProgressive();
  expect(segment.requestText).toBe("The ⟪WUPAGE0⟫ molecule contains oxygen.");
  expect(renderTranslations([{ id: segment.id, text: "⟪WUPAGE0⟫分子含氧。" }], "replace")).toEqual([segment.id]);
  expect(document.querySelector(".wupage-translation")?.innerHTML).toBe("CH<sub>2</sub>O分子含氧。");
  expect(document.querySelectorAll("#index")).toHaveLength(1);
  expect(invalidateStaleSegments()).toEqual([]);
  clearTranslations();
  expect(document.body.innerHTML).toBe(original);
});

it("leaves the source visible on damaged markers or a host change to an index", async () => {
  document.body.innerHTML = "<p>We detected CH<sub>3</sub>O radicals.</p>";
  const [segment] = await collectTextSegmentsProgressive();
  expect(segment.requestText).toBe("We detected ⟪WUPAGE0⟫ radicals.");
  for (const text of ["检测到自由基。", "检测到⟪WUPAGE0⟫⟪WUPAGE0⟫自由基。"]) {
    expect(renderTranslations([{ id: segment.id, text }], "replace")).toEqual([]);
  }
  expect(segment.element.innerHTML).toBe("We detected CH<sub>3</sub>O radicals.");
  document.querySelector("sub")!.textContent = "2";
  expect(renderTranslations([{ id: segment.id, text: "检测到⟪WUPAGE0⟫自由基。" }], "replace")).toEqual([]);
  expect(invalidateStaleSegments()).toContain(segment.id);
  expect(segment.element.innerHTML).toBe("We detected CH<sub>2</sub>O radicals.");
});
