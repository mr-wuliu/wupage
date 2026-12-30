// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelectionTranslationController } from "../src/content/selection-translation";
import { sendRuntimeRequest } from "../src/content/runtime";
import type { DictionaryEntry } from "../src/shared/dictionary";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";

vi.mock("../src/content/runtime", () => ({ sendRuntimeRequest: vi.fn() }));
let controller: SelectionTranslationController;
const entry: DictionaryEntry = { provider: "youdao", query: "example", word: "example", sourceUrl: "https://dict.youdao.com/result?word=example",
  pronunciations: [{ accent: "uk", phonetic: "ɪɡˈzɑːmpəl", audioUrl: "https://dict.youdao.com/dictvoice?audio=example&type=1" }],
  meanings: [{ partOfSpeech: "n.", definition: "例子；范例" }] };
const translationSettings = { ...DEFAULT_SETTINGS, sourceLang: "en" };

function root() { return document.getElementById("wupage-selection-tools")!.shadowRoot!; }
function card() { return root().querySelector<HTMLElement>(".card")!; }
function source() { return root().querySelector<HTMLTextAreaElement>(".word")!; }
function dictionaryRequests() {
  return vi.mocked(sendRuntimeRequest).mock.calls.map(([request]) => request).filter(request => request.type === "LOOKUP_DICTIONARY");
}
function edit(value: string) { source().focus(); source().value = value; source().dispatchEvent(new Event("input", { bubbles: true, composed: true })); }
function submit() { root().querySelector<HTMLButtonElement>(".submit-source")!.click(); }
function select(id = "first") {
  const range = document.createRange(); range.selectNodeContents(document.getElementById(id)!);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  document.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 }));
}
async function show() { select(); await vi.waitFor(() => expect(root().querySelector(".trigger-dot,.trigger-line")).not.toBeNull()); }
function open() { root().querySelector<HTMLButtonElement>(".trigger-dot,.trigger-line")!.click(); }

beforeEach(() => {
  document.body.innerHTML = '<p id="first">example</p><p id="second">running</p><textarea></textarea><p id="editable" contenteditable="true">secret</p>';
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: vi.fn(() => [new DOMRect(100, 50, 70, 20)]) });
  vi.mocked(sendRuntimeRequest).mockImplementation(async request => {
    if (request.type === "GET_SETTINGS") return translationSettings;
    if (request.type === "TRANSLATE_BATCH") return { translations: ["翻译结果"], cached: 0 };
    if (request.type === "VOCABULARY_GET") return null;
    if (request.type === "VOCABULARY_SAVE") return { ...entry, id: "saved-example", normalizedTerm: "example", savedAt: Date.now(), updatedAt: Date.now() };
    return entry;
  });
  controller = new SelectionTranslationController({ enabled: true, provider: "youdao", style: "dot" });
});
afterEach(() => {
  vi.useRealTimers();
  controller.dispose(); window.getSelection()?.removeAllRanges(); document.body.replaceChildren();
  delete (Range.prototype as Partial<Range>).getClientRects; vi.restoreAllMocks(); vi.mocked(sendRuntimeRequest).mockReset();
});

describe("selection through dictionary and vocabulary handlers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([true, false])("round-trips the full phrase through storage, exact match: %s", async exact => {
    const stored: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      runtime: { id: "test" },
      storage: { local: {
        get: async () => structuredClone(stored),
        set: async (values: Record<string, unknown>) => { Object.assign(stored, structuredClone(values)); }
      } }
    });
    const { lookupDictionary } = await import("../src/background/dictionary");
    const { handleVocabularyRequest } = await import("../src/background/vocabulary");
    const fetcher = vi.fn(async (url: string) => {
      expect(new URL(url).searchParams.get("q")).toBe("take off");
      return Response.json({ ec: { word: [
        { "return-phrase": "take", trs: [{ tran: "拿" }] },
        ...(exact ? [{ "return-phrase": "take off", trs: [{ tran: "起飞" }] }] : [])
      ] } });
    });
    vi.stubGlobal("fetch", fetcher);
    const sender = { id: "test" };
    const fallback = vi.mocked(sendRuntimeRequest).getMockImplementation()!;
    vi.mocked(sendRuntimeRequest).mockImplementation(async request => {
      if (request.type === "LOOKUP_DICTIONARY") return lookupDictionary(request.provider, request.query);
      if (request.type.startsWith("VOCABULARY_")) return handleVocabularyRequest({ ...request }, sender);
      return fallback(request);
    });
    controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "dictionary-first" });
    document.getElementById("first")!.textContent = "take  off";
    await show(); open();
    const star = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    await vi.waitFor(() => expect(!star.hidden && !star.disabled).toBe(true));
    expect(fetcher).toHaveBeenCalledOnce();
    star.click();
    await vi.waitFor(() => expect(star.getAttribute("aria-pressed")).toBe("true"));
    const saved = await handleVocabularyRequest({ type: "VOCABULARY_GET", term: "TAKE OFF" }, sender);
    expect(saved).toMatchObject({ term: "take  off", ...(exact
      ? { meanings: [{ definition: "起飞" }] } : { translation: "翻译结果", meanings: [] }) });
    star.click();
    await vi.waitFor(() => expect(star.getAttribute("aria-pressed")).toBe("false"));
    expect(await handleVocabularyRequest({ type: "VOCABULARY_LIST" }, sender)).toEqual([]);
  });
});

describe("selection shortcut auto-hide", () => {
  beforeEach(() => {
    controller.close();
    vi.useFakeTimers();
  });

  it.each(["dot", "underline"] as const)("hides the %s after two seconds without disturbing copying", style => {
    controller.update({ enabled: true, provider: "youdao", style });
    select();
    vi.advanceTimersByTime(30);
    const selector = style === "dot" ? ".trigger-dot" : ".trigger-line";
    expect(root().querySelector(selector)).not.toBeNull();
    vi.advanceTimersByTime(1000);
    document.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(999);
    expect(root().querySelector(selector)).not.toBeNull();
    vi.advanceTimersByTime(1);
    window.dispatchEvent(new Event("resize"));
    expect(root().querySelector(selector)).toBeNull();
    expect(getComputedStyle(root().host).display).toBe("none");
    expect(window.getSelection()?.toString()).toBe("example");
    expect(sendRuntimeRequest).not.toHaveBeenCalled();
  });

  it("gives a new selection the full custom delay even during the previous shortcut's last milliseconds", () => {
    controller.update({ enabled: true, provider: "youdao", style: "dot", triggerAutoHideSeconds: 1 });
    select();
    vi.advanceTimersByTime(30 + 990);
    select("second");
    vi.advanceTimersByTime(30 + 999);
    expect(root().querySelector(".trigger-dot")?.getAttribute("aria-label")).toContain("running");
    vi.advanceTimersByTime(1);
    expect(root().querySelector(".trigger-dot")).toBeNull();
  });

  it("applies changed delays to visible shortcuts, including zero to disable auto-hide", () => {
    const settings = { enabled: true, provider: "youdao", style: "dot" } as const;
    select();
    vi.advanceTimersByTime(30);
    controller.update({ ...settings, triggerAutoHideSeconds: 0 });
    vi.advanceTimersByTime(60000);
    expect(root().querySelector(".trigger-dot")).not.toBeNull();
    controller.update({ ...settings, triggerAutoHideSeconds: 3 });
    vi.advanceTimersByTime(2999);
    expect(root().querySelector(".trigger-dot")).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(root().querySelector(".trigger-dot")).toBeNull();
  });

  it("keeps a focused shortcut usable and never times out an opened card", async () => {
    select();
    vi.advanceTimersByTime(30);
    root().querySelector<HTMLButtonElement>(".trigger-dot")!.focus();
    vi.advanceTimersByTime(2000);
    open();
    await vi.advanceTimersByTimeAsync(3000);
    expect(card().hidden).toBe(false);
    expect(card().querySelector(".meanings")?.textContent).toContain("例子");
  });

  it("keeps the touch action bar available", () => {
    const event = new MouseEvent("pointerdown", { bubbles: true });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    document.dispatchEvent(event);
    select();
    vi.advanceTimersByTime(5000);
    expect(root().querySelector(".trigger-touch")).not.toBeNull();
  });
});

describe("selection dictionary UI", () => {
  it("keeps the idle overlay out of layout even without native popovers", async () => {
    const host = root().host;
    Object.defineProperty(host, "showPopover", { value: undefined });
    expect(getComputedStyle(host).display).toBe("none");
    await show();
    expect(getComputedStyle(host).display).toBe("block");
    open();
    expect(getComputedStyle(host).display).toBe("block");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(getComputedStyle(host).display).toBe("none");
  });

  it("keeps one pending card from the first lookup through a slow fallback translation", async () => {
    controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "dictionary-first" });
    document.getElementById("first")!.textContent = "new vocabulary";
    let finishLookup!: (entry: DictionaryEntry) => void;
    let finishTranslation!: (result: { translations: string[] }) => void;
    vi.mocked(sendRuntimeRequest)
      .mockImplementationOnce(() => new Promise(resolve => { finishLookup = resolve; }))
      .mockResolvedValueOnce(translationSettings)
      .mockImplementationOnce(() => new Promise(resolve => { finishTranslation = resolve; }));
    await show();
    vi.useFakeTimers();
    open();
    const body = root().querySelector<HTMLElement>(".body")!;
    function expectPending() {
      expect(card().hidden).toBe(false);
      expect(source().value).toBe("new vocabulary");
      expect(card().dataset.mode).toBe("pending");
      expect(body.getAttribute("aria-busy")).toBe("true");
      for (const selector of ["select", ".translation-service", "footer", ".favorite-word"]) {
        expect(card().querySelector<HTMLElement>(selector)!.hidden).toBe(true);
      }
    }
    expectPending();
    await vi.advanceTimersByTimeAsync(149);
    expect(body.textContent).toBe("");
    await vi.advanceTimersByTimeAsync(1);
    expect(body.textContent).toBe("正在查询…");
    finishLookup({ ...entry, word: "new" });
    await vi.advanceTimersByTimeAsync(0);
    expectPending();
    expect(body.textContent).toBe("正在查询…");
    finishTranslation({ translations: ["新单词"] });
    await vi.advanceTimersByTimeAsync(0);
    expect(body.textContent).toBe("新单词");
    expect(card().dataset.mode).toBe("translation");
    expect(card().querySelector<HTMLElement>(".translation-service")!.hidden).toBe(false);
    expect(body.hasAttribute("aria-busy")).toBe(false);
  });

  it("renders a fast dictionary result immediately and skips the delayed hint", async () => {
    await show();
    vi.useFakeTimers();
    open();
    expect(card().dataset.mode).toBe("pending");
    await vi.advanceTimersByTimeAsync(0);
    expect(card().dataset.mode).toBe("dictionary");
    expect(card().querySelector<HTMLElement>("footer")!.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(card().querySelector(".meanings")?.textContent).toContain("例子");
  });
  it("shows a failed save and clears its visible error on retry and success", async () => {
    await show(); open();
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    const status = root().querySelector<HTMLElement>(".favorite-status")!;
    await vi.waitFor(() => { expect(favorite.hidden).toBe(false); expect(favorite.disabled).toBe(false); });
    vi.mocked(sendRuntimeRequest).mockRejectedValueOnce(new Error("Vocabulary data exceeds the local storage limit."));
    favorite.click();
    await vi.waitFor(() => expect(status.classList.contains("is-error")).toBe(true));
    expect(status.textContent).toContain("storage limit");
    expect(status.getAttribute("role")).toBe("status");
    expect(favorite.disabled).toBe(false);
    expect(favorite.getAttribute("aria-pressed")).toBe("false");
    favorite.click();
    expect(status.classList.contains("is-error")).toBe(false);
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(status.classList.contains("is-error")).toBe(false);
  });
  it("shows a failed removal without changing the saved state and allows retry", async () => {
    await show(); open();
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    const status = root().querySelector<HTMLElement>(".favorite-status")!;
    await vi.waitFor(() => { expect(favorite.hidden).toBe(false); expect(favorite.disabled).toBe(false); });
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    vi.mocked(sendRuntimeRequest).mockRejectedValueOnce(new Error("Could not update vocabulary storage."));
    favorite.click();
    await vi.waitFor(() => expect(status.classList.contains("is-error")).toBe(true));
    expect(status.textContent).toContain("Could not update");
    expect(favorite.disabled).toBe(false);
    expect(favorite.getAttribute("aria-pressed")).toBe("true");
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("false"));
    expect(status.classList.contains("is-error")).toBe(false);
  });
  it("shows favorite lookup errors and clears them for the next selection", async () => {
    const runtime = vi.mocked(sendRuntimeRequest).getMockImplementation()!;
    vi.mocked(sendRuntimeRequest).mockImplementation(async request => {
      if (request.type === "VOCABULARY_GET") throw new Error("Could not read vocabulary storage.");
      return runtime(request);
    });
    await show(); open();
    const status = root().querySelector<HTMLElement>(".favorite-status")!;
    await vi.waitFor(() => expect(status.classList.contains("is-error")).toBe(true));
    expect(status.textContent).toContain("Could not read");
    vi.mocked(sendRuntimeRequest).mockImplementation(runtime);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(status.classList.contains("is-error")).toBe(false);
    select("second");
    await vi.waitFor(() => expect(root().querySelector(".trigger-dot")).not.toBeNull());
    open();
    await vi.waitFor(() => expect(root().querySelector<HTMLButtonElement>(".favorite-word")!.disabled).toBe(false));
    expect(status.textContent).toBe("");
    expect(status.classList.contains("is-error")).toBe(false);
  });
  it("rechecks an unknown favorite state before allowing a write", async () => {
    const runtime = vi.mocked(sendRuntimeRequest);
    runtime.mockResolvedValueOnce(entry).mockRejectedValueOnce(new Error("Storage temporarily unavailable"))
      .mockResolvedValueOnce({ id: "existing" });
    await show(); open();
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    await vi.waitFor(() => expect(root().querySelector(".favorite-status")?.textContent).toContain("unavailable"));
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(runtime.mock.calls.map(([message]) => message.type)).toEqual(["LOOKUP_DICTIONARY", "VOCABULARY_GET", "VOCABULARY_GET"]);
    favorite.click();
    expect(runtime).toHaveBeenLastCalledWith({ type: "VOCABULARY_DELETE", id: "existing" });
  });
  it.each(["youdao", "bing"] as const)("keeps the full phrase and falls back to translation when %s returns only a component word", async provider => {
    controller.update({ enabled: true, provider, style: "dot", queryMode: "dictionary-first" });
    document.getElementById("first")!.textContent = "new vocabulary";
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, provider, query: "new vocabulary", word: "new",
      meanings: [{ partOfSpeech: "adj.", definition: "新的" }] });
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
    expect(source().value).toBe("new vocabulary");
    expect(card().classList.contains("translation-mode")).toBe(true);
    expect(card().dataset.mode).toBe("translation");
    expect(root().querySelector<HTMLSelectElement>("select")?.hidden).toBe(true);
    expect(root().querySelector<HTMLElement>("footer")?.hidden).toBe(true);
    expect(root().querySelector(".phonetics,.meanings")).toBeNull();
    expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH", texts: ["new vocabulary"] }));
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    await vi.waitFor(() => expect(favorite.disabled).toBe(false));
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_SAVE", entry: {
      term: "new vocabulary", meanings: [], pronunciations: [], translation: "翻译结果"
    } });
  });
  it("retains the selected spelling in the heading and favorites when the dictionary returns a lemma", async () => {
    document.getElementById("first")!.textContent = "Running";
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, query: "Running", word: "run" });
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    expect(source().value).toBe("Running");
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    await vi.waitFor(() => expect(favorite.disabled).toBe(false));
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_SAVE", entry: expect.objectContaining({ term: "Running" }) });
  });
  it("displays the full dictionary phrase despite a typographic apostrophe in the selection", async () => {
    controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "dictionary-first" });
    document.getElementById("first")!.textContent = "don’t give up";
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, word: "don't give up" });
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".body")?.hasAttribute("aria-busy")).toBe(false));
    expect(card().dataset.mode).toBe("dictionary");
    expect(source().value).toBe("don’t give up");
  });
  it("translates a single word directly when translation is preferred and keeps favorites available", async () => {
    controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "translation-first" });
    await show();
    expect(root().querySelector(".trigger-dot")?.getAttribute("title")).toBe("翻译");
    open();
    expect(card().dataset.mode).toBe("translation");
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
    expect(dictionaryRequests()).toHaveLength(0);
    expect(root().querySelector<HTMLButtonElement>(".favorite-word")?.hidden).toBe(false);
  });
  it.each([false, true])("looks up a four-word phrase with Bing when dictionaries are preferred, missing definitions: %s", async missing => {
    const phrase = "a blessing in disguise";
    controller.update({ enabled: true, provider: "bing", style: "dot", queryMode: "dictionary-first" });
    document.getElementById("first")!.textContent = phrase;
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, provider: "bing", query: phrase, word: phrase,
      meanings: missing ? [] : entry.meanings });
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(missing ? ".selection-translation" : ".meanings")).not.toBeNull());
    expect(dictionaryRequests()).toEqual([{ type: "LOOKUP_DICTIONARY", provider: "bing", query: phrase }]);
    expect(vi.mocked(sendRuntimeRequest).mock.calls.filter(([request]) => request.type === "TRANSLATE_BATCH")).toHaveLength(missing ? 1 : 0);
  });
  it.each(["take off", "a blessing in disguise"])("translates %s directly by default", async phrase => {
    document.getElementById("first")!.textContent = phrase;
    await show();
    expect(root().querySelector(".trigger-dot")?.getAttribute("title")).toBe("翻译");
    open();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")).not.toBeNull());
    expect(dictionaryRequests()).toHaveLength(0);
    expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH", texts: [phrase] }));
  });
  it("invalidates a pending lookup when the query mode changes", async () => {
    let finish!: (value: DictionaryEntry) => void;
    vi.mocked(sendRuntimeRequest).mockImplementationOnce(() => new Promise(resolve => { finish = resolve as typeof finish; }));
    await show(); open();
    controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "translation-first" });
    expect(card().hidden).toBe(true);
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
    finish(entry); await Promise.resolve(); await Promise.resolve();
    expect(card().dataset.mode).toBe("translation");
    expect(root().querySelector(".meanings")).toBeNull();
  });
  it("shows and saves an exact glossary translation locally and allows switching to an online dictionary", async () => {
    controller.updateGlossary([{ id: "custom", name: "自定义", enabled: true,
      entries: [{ id: "example", site: "*", source: "example", target: "示范" }] }]);
    await show(); open();
    const picker = root().querySelector<HTMLSelectElement>("header select")!;
    expect(card().dataset.mode).toBe("glossary");
    expect(picker.value).toBe("glossary");
    expect(root().querySelector(".body")?.textContent).toBe("示范");
    expect(sendRuntimeRequest).toHaveBeenCalledExactlyOnceWith({ type: "VOCABULARY_GET", term: "example" });
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    await vi.waitFor(() => expect(favorite.disabled).toBe(false));
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_SAVE", entry: {
      term: "example", meanings: [], pronunciations: [], translation: "示范"
    } });
    picker.value = "youdao";
    picker.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(root().querySelector(".meanings")?.textContent).toContain("例子"));
    expect(dictionaryRequests()).toEqual([{ type: "LOOKUP_DICTIONARY", provider: "youdao", query: "example" }]);
    picker.value = "glossary";
    picker.dispatchEvent(new Event("change"));
    expect(root().querySelector(".body")?.textContent).toBe("示范");
  });
  it("recovers a native touch selection after pointer cancellation and waits for activation", async () => {
    const event = new MouseEvent("pointerdown", { bubbles: true });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    document.getElementById("first")!.dispatchEvent(event);
    const range = document.createRange(); range.selectNodeContents(document.getElementById("first")!);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    const cancel = new Event("pointercancel", { bubbles: true });
    Object.defineProperty(cancel, "pointerType", { value: "touch" });
    document.dispatchEvent(cancel);
    document.dispatchEvent(new Event("selectionchange"));
    await vi.waitFor(() => expect(root().querySelector(".trigger-touch")?.textContent).toBe("查词"));
    expect(sendRuntimeRequest).not.toHaveBeenCalled();
    expect(root().querySelector(".trigger-dot,.trigger-line")).toBeNull();
    root().querySelector<HTMLButtonElement>(".trigger-touch")!.click();
    await vi.waitFor(() => expect(root().querySelector(".meanings")?.textContent).toContain("例子"));
    expect(window.getSelection()?.toString()).toBe("example");
  });
  it("keeps a touch editor open when keyboard scrolling moves the source offscreen", async () => {
    const event = new MouseEvent("pointerdown", { bubbles: true });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    document.getElementById("first")!.dispatchEvent(event); select();
    await vi.waitFor(() => expect(root().querySelector(".trigger-touch")).not.toBeNull());
    root().querySelector<HTMLButtonElement>(".trigger-touch")!.click();
    await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    source().focus();
    vi.mocked(Range.prototype.getClientRects).mockReturnValue([] as unknown as DOMRectList);
    document.dispatchEvent(new Event("scroll")); window.dispatchEvent(new Event("resize"));
    expect(card().hidden).toBe(false); expect(source().value).toBe("example");
    expect(card().style.top).not.toBe("");
  });
  it("rejects a selection that crosses an editor even when both endpoints are ordinary prose", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<main><p id="start">Public introduction.</p><div contenteditable="plaintext-only">Private unsent draft.</div><p id="end">Public conclusion.</p></main>';
    const range = document.createRange();
    range.setStart(document.querySelector("#start")!.firstChild!, 0);
    range.setEnd(document.querySelector("#end")!.firstChild!, 18);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    await vi.advanceTimersByTimeAsync(50);
    expect(root().querySelector(".trigger-dot,.trigger-line")).toBeNull();
    expect(sendRuntimeRequest).not.toHaveBeenCalled();
  });
  it("applies custom submission and dismissal immediately without intercepting normal editor input", async () => {
    await show(); open(); await vi.waitFor(() => expect(card().hidden).toBe(false));
    controller.updateShortcuts(undefined, { "selection-submit": "Alt+Enter", "dismiss-overlays": "Alt+Escape" });
    edit("Another sentence for translation.");
    vi.mocked(sendRuntimeRequest).mockClear();
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    expect(sendRuntimeRequest).not.toHaveBeenCalled();
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH" })));
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(card().hidden).toBe(false);
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", altKey: true, isComposing: true, bubbles: true }));
    expect(card().hidden).toBe(false);
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", altKey: true, bubbles: true }));
    expect(card().hidden).toBe(true);
  });
  it("hides entry points for missing selections and disabled selection translation", async () => {
    vi.useFakeTimers();
    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    await vi.advanceTimersByTimeAsync(50);
    expect(root().querySelector(".trigger-dot,.trigger-line")).toBeNull();
    controller.update({ enabled: false, provider: "youdao", style: "dot" });
    select(); await vi.advanceTimersByTimeAsync(50);
    expect(root().querySelector(".trigger-dot,.trigger-line")).toBeNull();
    expect(sendRuntimeRequest).not.toHaveBeenCalled();
  });
  it("only queries after activation, retains the browser selection and renders pronunciation and meanings", async () => {
    await show(); expect(sendRuntimeRequest).not.toHaveBeenCalled();
    const event = new MouseEvent("pointerdown", { bubbles: true, composed: true, cancelable: true });
    root().querySelector("button")!.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
    expect(window.getSelection()?.toString()).toBe("example");
    open(); await vi.waitFor(() => expect(root().querySelector(".meanings")?.textContent).toContain("例子"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "LOOKUP_DICTIONARY", provider: "youdao", query: "example" });
    expect(root().querySelector(".phonetics")?.textContent).toContain("ɪɡˈzɑːmpəl");
    expect(root().querySelector(".speak")?.getAttribute("aria-label")).toBe("播放英式发音");
  });
  it("saves and removes a dictionary word from the favorite button", async () => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    expect(favorite.hidden).toBe(false);
    expect(favorite.getAttribute("aria-pressed")).toBe("false");
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_SAVE", entry: expect.objectContaining({
      term: "example", dictionaryProvider: "youdao", meanings: entry.meanings
    }) });
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("false"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_DELETE", id: "saved-example" });
  });
  it("draws one underline per line without modifying the selected page nodes", async () => {
    controller.update({ enabled: true, provider: "bing", style: "underline" });
    vi.mocked(Range.prototype.getClientRects).mockReturnValue([new DOMRect(10, 10, 30, 20), new DOMRect(40, 10, 20, 20), new DOMRect(10, 35, 40, 20)] as unknown as DOMRectList);
    await show();
    expect(root().querySelectorAll(".trigger-line")).toHaveLength(2);
    expect(document.getElementById("first")?.innerHTML).toBe("example");
    expect(root().querySelector<HTMLButtonElement>(".trigger-line")?.style.width).toBe("50px");
  });
  it("looks up Chinese pinyin and explanations on activation while retaining the English dictionary preference", async () => {
    controller.update({ enabled: true, provider: "bing", style: "dot" });
    document.getElementById("first")!.textContent = "齉";
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, query: "齉", word: "齉",
      pronunciations: [{ accent: "pinyin", phonetic: "nàng" }], meanings: [{ partOfSpeech: "形容词", definition: "鼻子不通气；发音不清" }] });
    await show(); expect(sendRuntimeRequest).not.toHaveBeenCalled();
    expect(root().querySelector(".trigger-dot")?.getAttribute("title")).toBe("查词");
    open(); await vi.waitFor(() => expect(root().querySelector(".meanings")?.textContent).toContain("鼻子不通气"));
    expect(dictionaryRequests()).toEqual([{ type: "LOOKUP_DICTIONARY", provider: "youdao", query: "齉" }]);
    expect(root().querySelector(".phonetics")?.textContent).toBe("拼音 nàng");
    expect(root().querySelector<HTMLSelectElement>("select")?.value).toBe("youdao");
    expect(root().querySelector<HTMLOptionElement>('option[value="bing"]')?.disabled).toBe(true);
    expect(source().lang).toBe("zh-CN");
    expect(root().querySelector("footer a")?.getAttribute("href")).toContain("lang=zh");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    document.getElementById("first")!.textContent = "example";
    await show(); open(); await vi.waitFor(() => expect(dictionaryRequests().at(-1)).toEqual({ type: "LOOKUP_DICTIONARY", provider: "bing", query: "example" }));
    expect(root().querySelector<HTMLOptionElement>('option[value="bing"]')?.disabled).toBe(false);
  });
  it("shows all Chinese readings and associates meanings with their pronunciation", async () => {
    document.getElementById("first")!.textContent = "重";
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, query: "重", word: "重",
      pronunciations: [{ accent: "pinyin", phonetic: "chóng" }, { accent: "pinyin", phonetic: "zhòng" }],
      meanings: [{ partOfSpeech: "动词", pronunciation: "chóng", definition: "重叠；重复" }, { partOfSpeech: "形容词", pronunciation: "zhòng", definition: "重量大" }] });
    await show(); open(); await vi.waitFor(() => expect(root().querySelectorAll(".meaning-pronunciation")).toHaveLength(2));
    expect(root().querySelector(".phonetics")?.textContent).toContain("拼音 chóng");
    expect(root().querySelector(".phonetics")?.textContent).toContain("拼音 zhòng");
    expect(root().querySelector(".meanings li")?.textContent).toContain("chóng重叠；重复");
  });
  it("retains Chinese pinyin when no meanings are provided instead of translating it away", async () => {
    document.getElementById("first")!.textContent = "你好";
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, query: "你好", word: "你好",
      pronunciations: [{ accent: "pinyin", phonetic: "nǐ hǎo" }], meanings: [] });
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".phonetics")?.textContent).toBe("拼音 nǐ hǎo"));
    expect(dictionaryRequests()).toHaveLength(1);
    expect(card().dataset.mode).toBe("dictionary");
    expect(root().querySelector(".notice")?.textContent).toContain("未找到词典释义");
  });
  it.each(["这是一句需要直接翻译的中文", "你好！", "翻訳する"])("translates sentences and kana selections directly: %s", async text => {
    document.getElementById("first")!.textContent = text;
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".selection-translation")).not.toBeNull());
    expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH", texts: [text] }));
    expect(vi.mocked(sendRuntimeRequest).mock.calls.some(([request]) => request.type === "LOOKUP_DICTIONARY")).toBe(false);
  });
  it("ignores stale text selections in form fields, oversized text and a disabled feature", async () => {
    document.querySelector("textarea")!.focus(); select(); await new Promise(resolve => setTimeout(resolve, 60));
    expect(root().querySelector(".trigger-dot")).toBeNull();
    document.querySelector("textarea")!.blur(); document.getElementById("first")!.textContent = "a".repeat(5001);
    select(); await new Promise(resolve => setTimeout(resolve, 60)); expect(root().querySelector(".trigger-dot")).toBeNull();
    controller.update({ enabled: false, provider: "youdao", style: "dot" }); document.getElementById("first")!.textContent = "hello";
    select(); await new Promise(resolve => setTimeout(resolve, 60)); expect(root().querySelector(".trigger-dot")).toBeNull();
    expect(sendRuntimeRequest).not.toHaveBeenCalled();
  });
  it("does not let a late result replace the newly selected word", async () => {
    let finish!: (value: DictionaryEntry) => void;
    vi.mocked(sendRuntimeRequest).mockImplementationOnce(() => new Promise(resolve => { finish = resolve as typeof finish; }));
    await show(); open();
    document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    select("second"); await vi.waitFor(() => expect(root().querySelector(".trigger-dot")).not.toBeNull());
    vi.mocked(sendRuntimeRequest).mockResolvedValue({ ...entry, query: "running", word: "running" });
    open(); await vi.waitFor(() => expect(source().value).toBe("running"));
    finish(entry); await Promise.resolve(); await Promise.resolve();
    expect(source().value).toBe("running");
  });
  it("switches dictionaries manually and retries a failed dictionary request", async () => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    const provider = root().querySelector("select")!;
    vi.mocked(sendRuntimeRequest).mockRejectedValueOnce(new Error("请求频繁"));
    provider.value = "bing"; provider.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(root().querySelector(".notice")?.textContent).toContain("请求频繁"));
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, provider: "bing" });
    root().querySelector<HTMLButtonElement>(".retry")!.click();
    await vi.waitFor(() => expect(root().querySelector(".meanings")?.textContent).toContain("例子"));
    expect(dictionaryRequests().at(-1)).toEqual({ type: "LOOKUP_DICTIONARY", provider: "bing", query: "example" });
    expect(root().querySelector("footer a")?.getAttribute("href")).toContain("cn.bing.com/dict/search");
  });
  it.each(["take off", "in terms of", "international trading", "a blessing in disguise", "a".repeat(34) + " b c d"])("looks up and saves a short phrase before requesting translation: %s", async phrase => {
    controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "dictionary-first" });
    document.getElementById("first")!.textContent = phrase;
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, query: phrase, word: phrase });
    await show();
    expect(root().querySelector(".trigger-dot")?.getAttribute("title")).toBe("查词");
    open();
    await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    expect(card().classList.contains("translation-mode")).toBe(false);
    expect(dictionaryRequests()).toEqual([{ type: "LOOKUP_DICTIONARY", provider: "youdao", query: phrase }]);
    expect(sendRuntimeRequest).not.toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH" }));
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    await vi.waitFor(() => expect(favorite.disabled).toBe(false));
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_SAVE", entry: expect.objectContaining({
      term: phrase, dictionaryProvider: "youdao", meanings: entry.meanings
    }) });
  });
  it("falls back to translation and can save a short phrase without dictionary meanings", async () => {
    controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "dictionary-first" });
    document.getElementById("first")!.textContent = "take off";
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, query: "take off", word: "take off", meanings: [] });
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
    expect(card().classList.contains("translation-mode")).toBe(true);
    expect(card().dataset.mode).toBe("translation");
    expect(vi.mocked(sendRuntimeRequest).mock.calls.map(([request]) => request.type))
      .toEqual(["LOOKUP_DICTIONARY", "GET_SETTINGS", "TRANSLATE_BATCH", "VOCABULARY_GET"]);
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    await vi.waitFor(() => expect(favorite.disabled).toBe(false));
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_SAVE", entry: {
      term: "take off", meanings: [], pronunciations: [], translation: "翻译结果"
    } });
  });
  it.each(["a b c d e", "at the end of the day", "a".repeat(41), "a".repeat(35) + " b c d"])("translates text beyond the word or character limit directly: %s", async text => {
    controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "dictionary-first" });
    document.getElementById("first")!.textContent = text;
    await show(); expect(sendRuntimeRequest).not.toHaveBeenCalled(); open();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "TRANSLATE_BATCH", texts: [text],
      providerId: translationSettings.activeProviderId, sourceLang: "en", targetLang: translationSettings.targetLang });
    expect(vi.mocked(sendRuntimeRequest).mock.calls.some(([request]) => request.type === "LOOKUP_DICTIONARY")).toBe(false);
    expect(card().dataset.mode).toBe("translation");
    expect(root().querySelector<HTMLSelectElement>("select")?.hidden).toBe(true);
    expect(root().querySelector<HTMLElement>("footer")?.hidden).toBe(true);
    expect(root().querySelector(".translation-service")?.textContent).toBe("Microsoft 翻译");
    expect(root().querySelector(".phonetics")).toBeNull();
  });
  it("hides favorites above 1000 characters and still translates the entire edited selection", async () => {
    document.getElementById("first")!.textContent = "𠮷".repeat(1000);
    await show(); open();
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    await vi.waitFor(() => expect(favorite.hidden).toBe(false));
    for (const size of [1001, 5000]) {
      const text = "𠮷".repeat(size);
      edit(text); submit();
      await vi.waitFor(() => expect(card().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
      expect(favorite.hidden).toBe(true);
      expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH", texts: [text] }));
      expect(sendRuntimeRequest).not.toHaveBeenCalledWith({ type: "VOCABULARY_GET", term: text });
    }
  });
  it("saves and removes a sentence translation with the same favorite button", async () => {
    const text = "This is a sentence to translate.";
    document.getElementById("first")!.textContent = text;
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")).not.toBeNull());
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    expect(favorite.hidden).toBe(false);
    await vi.waitFor(() => expect(favorite.disabled).toBe(false));
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_SAVE", entry: {
      term: text, meanings: [], pronunciations: [], translation: "翻译结果"
    } });
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("false"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_DELETE", id: "saved-example" });
  });
  it("falls back to translation only when the single word has no dictionary meanings", async () => {
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, meanings: [], pronunciations: [] });
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
    expect(vi.mocked(sendRuntimeRequest).mock.calls.map(([request]) => request.type))
      .toEqual(["LOOKUP_DICTIONARY", "GET_SETTINGS", "TRANSLATE_BATCH", "VOCABULARY_GET"]);
    expect(root().querySelector(".notice")).toBeNull();
  });
  it("uses the Firefox local provider without choosing another online translation service", async () => {
    const settings = { ...translationSettings, activeProviderId: "firefox-local", sourceLang: "fr", targetLang: "en" };
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce(settings).mockResolvedValueOnce({ translations: ["hello world"], cached: 0 });
    document.getElementById("first")!.textContent = "bonjour le monde!";
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("hello world"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "TRANSLATE_BATCH", texts: ["bonjour le monde!"],
      providerId: "firefox-local", sourceLang: "fr", targetLang: "en" });
  });
  it("accepts paragraphs longer than the dictionary limit and preserves line breaks", async () => {
    const paragraph = "Read this paragraph.\n".repeat(10).trim();
    document.getElementById("first")!.textContent = paragraph;
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce(translationSettings).mockResolvedValueOnce({ translations: ["第一行\n第二行"], cached: 0 });
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("第一行\n第二行"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH", texts: [paragraph] }));
    expect(source().value).toBe(paragraph);
  });
  it("retries a failed fallback translation without querying the empty dictionary again", async () => {
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, meanings: [] })
      .mockResolvedValueOnce(translationSettings).mockRejectedValueOnce(new Error("本地模型未安装"));
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".notice")?.textContent).toContain("本地模型未安装"));
    root().querySelector<HTMLButtonElement>(".retry")!.click();
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
    expect(vi.mocked(sendRuntimeRequest).mock.calls.filter(([request]) => request.type === "LOOKUP_DICTIONARY")).toHaveLength(1);
  });
  it("reports dictionary outages without interpreting them as an unlisted word", async () => {
    vi.mocked(sendRuntimeRequest).mockRejectedValueOnce(new Error("词典请求过于频繁"));
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".notice")?.textContent).toContain("请求过于频繁"));
    expect(sendRuntimeRequest).toHaveBeenCalledOnce();
    expect(card().dataset.mode).toBe("dictionary");
  });
  it("ignores a translation that finishes after a different word is selected", async () => {
    let finish!: (value: unknown) => void;
    document.getElementById("first")!.textContent = "old selected phrase.";
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce(translationSettings)
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await show(); open();
    await vi.waitFor(() => expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH" })));
    document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    select("second"); await vi.waitFor(() => expect(root().querySelector(".trigger-dot")).not.toBeNull());
    vi.mocked(sendRuntimeRequest).mockResolvedValue({ ...entry, word: "running", query: "running" });
    open(); await vi.waitFor(() => expect(source().value).toBe("running"));
    finish({ translations: ["旧译文"], cached: 0 }); await Promise.resolve(); await Promise.resolve();
    expect(root().querySelector(".selection-translation")).toBeNull();
    expect(source().value).toBe("running");
  });
  it("provides a concise recovery message for an outdated background", async () => {
    vi.mocked(sendRuntimeRequest).mockRejectedValueOnce(new Error('Unhandled message: {"type":"LOOKUP_DICTIONARY"}'));
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".notice")?.textContent).toContain("重新加载扩展"));
    expect(root().querySelector(".body")?.textContent).not.toContain("LOOKUP_DICTIONARY");
  });
  it("plays audio through the extension and cancels it when dismissed", async () => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".speak")).not.toBeNull());
    root().querySelector<HTMLButtonElement>(".speak")!.click();
    await vi.waitFor(() => expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "PLAY_DICTIONARY_AUDIO", provider: "youdao", url: entry.pronunciations[0].audioUrl }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(card().hidden).toBe(true);
    expect(sendRuntimeRequest).toHaveBeenLastCalledWith({ type: "STOP_DICTIONARY_AUDIO" });
  });
  it("keeps the card open while copying its text and scrolling the page", async () => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    root().querySelector(".meanings")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, composed: true }));
    expect(card().hidden).toBe(false);
    vi.mocked(Range.prototype.getClientRects).mockReturnValue([] as unknown as DOMRectList);
    document.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(card().hidden).toBe(false);
    expect(root().querySelector(".meanings")).not.toBeNull();
  });
  it("moves the trigger with the selection and shows it again when it returns to view", async () => {
    await show();
    vi.mocked(Range.prototype.getClientRects).mockReturnValue([new DOMRect(100, 100, 70, 20)] as unknown as DOMRectList);
    document.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(root().querySelector<HTMLElement>(".trigger-dot")?.style.top).toBe("112px"));
    vi.mocked(Range.prototype.getClientRects).mockReturnValue([] as unknown as DOMRectList);
    document.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(root().querySelector(".trigger-dot")).toBeNull());
    vi.mocked(Range.prototype.getClientRects).mockReturnValue([new DOMRect(100, 60, 70, 20)] as unknown as DOMRectList);
    document.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(root().querySelector<HTMLElement>(".trigger-dot")?.style.top).toBe("72px"));
  });
  it("renders dictionary strings as text rather than page markup", async () => {
    vi.mocked(sendRuntimeRequest).mockResolvedValue({ ...entry, word: '<img src=x onerror="alert(1)">', meanings: [{ partOfSpeech: "n.", definition: "<script>bad()</script>" }] });
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")?.textContent).toContain("<script>bad()</script>"));
    expect(source().value).toBe("example");
    expect(root().querySelector("img,script")).toBeNull();
  });
});

describe("selection translation in form fields", () => {
  async function showControl(value = "Before selected phrase after", start = 7, end = 22) {
    const field = document.querySelector("textarea")!;
    field.value = value;
    vi.spyOn(field, "getBoundingClientRect").mockReturnValue(new DOMRect(80, 50, 400, 40));
    field.focus(); field.setSelectionRange(start, end);
    field.dispatchEvent(new Event("select", { bubbles: true }));
    await vi.waitFor(() => expect(root().querySelector(".trigger-dot")).not.toBeNull());
    return field;
  }
  async function translated() {
    open(); await vi.waitFor(() => expect(root().querySelector(".selection-translation")).not.toBeNull());
    return root().querySelector<HTMLButtonElement>(".replace-selection")!;
  }
  it("translates only the selected input text and replaces it after focus moves into the card", async () => {
    const field = await showControl();
    expect(sendRuntimeRequest).not.toHaveBeenCalled();
    const replace = await translated();
    expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH", texts: ["selected phrase"] }));
    expect(field.value).toBe("Before selected phrase after");
    expect(document.activeElement?.id).toBe("wupage-selection-tools");
    const input = vi.fn(); field.addEventListener("input", input);
    replace.click();
    expect(field.value).toBe("Before 翻译结果 after");
    expect(field.selectionStart).toBe("Before 翻译结果".length);
    expect(input).toHaveBeenCalledOnce(); expect(card().hidden).toBe(true);
  });
  it.each(["auto", "dictionary-first", "translation-first"] as const)("translates single words in fields directly in %s mode and uses a dot for the underline setting", async queryMode => {
    controller.update({ enabled: true, provider: "youdao", style: "underline", queryMode });
    await showControl("example", 0, 7); await translated();
    expect(vi.mocked(sendRuntimeRequest).mock.calls.map(([request]) => request.type)).toEqual(["GET_SETTINGS", "TRANSLATE_BATCH", "VOCABULARY_GET"]);
  });
  it("can save an input translation without replacing the draft", async () => {
    const field = await showControl(); await translated();
    const favorite = root().querySelector<HTMLButtonElement>(".favorite-word")!;
    expect(favorite.hidden).toBe(false);
    await vi.waitFor(() => expect(favorite.disabled).toBe(false));
    favorite.click();
    await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith({ type: "VOCABULARY_SAVE", entry: {
      term: "selected phrase", meanings: [], pronunciations: [], translation: "翻译结果"
    } });
    expect(field.value).toBe("Before selected phrase after");
    expect(root().querySelector<HTMLButtonElement>(".replace-selection")!.disabled).toBe(false);
  });
  it("recovers an input selection made before a lazily loaded controller is initialized", async () => {
    controller.dispose();
    const field = document.querySelector("textarea")!;
    field.value = "selected phrase";
    vi.spyOn(field, "getBoundingClientRect").mockReturnValue(new DOMRect(80, 50, 400, 40));
    field.focus(); field.setSelectionRange(0, 15);
    controller = new SelectionTranslationController({ enabled: true, provider: "youdao", style: "dot" });
    await vi.waitFor(() => expect(root().querySelector(".trigger-dot")).not.toBeNull());
    expect(sendRuntimeRequest).not.toHaveBeenCalled();
  });
  it("refreshes the selection when an old entry point is clicked before the debounce finishes", async () => {
    const field = await showControl();
    field.setSelectionRange(0, 6);
    await translated();
    expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ texts: ["Before"] }));
  });
  it("supports a contenteditable selection without translating its surrounding draft", async () => {
    document.getElementById("editable")!.textContent = "private selected phrase";
    const range = document.createRange(); range.setStart(document.getElementById("editable")!.firstChild!, 8);
    range.setEnd(document.getElementById("editable")!.firstChild!, 23);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    await vi.waitFor(() => expect(root().querySelector(".trigger-dot")).not.toBeNull());
    const replace = await translated();
    expect(replace.hidden).toBe(false); expect(replace.disabled).toBe(false);
    expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ texts: ["selected phrase"] }));
    expect(document.getElementById("editable")!.textContent).toBe("private selected phrase");
  });
  it("shows read-only translations without a replacement action", async () => {
    document.querySelector("textarea")!.readOnly = true;
    await showControl(); await translated();
    expect(root().querySelector<HTMLElement>(".result-actions")!.hidden).toBe(true);
  });
  it("keeps the card open when blurring the source field resets its internal scroll", async () => {
    const field = await showControl(); await translated();
    field.dispatchEvent(new Event("scroll", { bubbles: true }));
    expect(card().hidden).toBe(false);
    document.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(card().hidden).toBe(false);
  });
  it("refuses a changed draft even when its selected substring still matches", async () => {
    const field = await showControl(); const replace = await translated();
    field.value += " new draft";
    replace.click();
    expect(field.value).toBe("Before selected phrase after new draft");
    expect(root().querySelector(".result-actions [role='status']")!.textContent).toContain("原文已变化");
    expect(replace.disabled).toBe(true);
  });
  it("invalidates replacement when typing occurs during an unfinished translation", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce(translationSettings)
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const field = await showControl(); open();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    field.dispatchEvent(new InputEvent("input", { bubbles: true, data: "x" }));
    finish({ translations: ["旧译文"], cached: 0 });
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")).not.toBeNull());
    expect(root().querySelector<HTMLButtonElement>(".replace-selection")!.disabled).toBe(true);
    expect(field.value).toBe("Before selected phrase after");
  });
  it("clears an old replacement action when editing or resubmitting the card source", async () => {
    await showControl(); await translated();
    edit("new phrase");
    expect(root().querySelector<HTMLElement>(".result-actions")!.hidden).toBe(true);
    submit(); await vi.waitFor(() => expect(root().querySelector(".selection-translation")).not.toBeNull());
    expect(root().querySelector<HTMLElement>(".result-actions")!.hidden).toBe(false);
  });
});

describe("editing selected text in the card", () => {
  it("independently disables keyboard submission and Escape without disabling buttons", async () => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    controller.updateShortcuts({ "selection-submit": false, "dismiss-overlays": false });
    edit("edited sentence."); const calls = vi.mocked(sendRuntimeRequest).mock.calls.length;
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, composed: true }));
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(card().hidden).toBe(false); expect(sendRuntimeRequest).toHaveBeenCalledTimes(calls);
    expect(root().querySelector(".submit-source")?.getAttribute("title")).toBe("翻译");
    submit(); await vi.waitFor(() => expect(root().querySelector(".selection-translation")).not.toBeNull());
    controller.updateShortcuts(undefined);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(card().hidden).toBe(true);
  });
  it("keeps editor keystrokes away from page shortcuts and still supports Escape", async () => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    const listener = vi.fn();
    const events = new AbortController();
    document.addEventListener("keydown", listener, { signal: events.signal });
    document.addEventListener("keyup", listener, { signal: events.signal });
    try {
      edit("draft sentence");
      source().dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true, composed: true }));
      source().dispatchEvent(new KeyboardEvent("keyup", { key: "g", bubbles: true, composed: true }));
      expect(listener).not.toHaveBeenCalled();
      source().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, composed: true }));
      expect(card().hidden).toBe(false);
      source().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
      expect(card().hidden).toBe(true);
    } finally { events.abort(); }
  });
  it("submits an edited word without modifying or reselecting the original page text", async () => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    const calls = vi.mocked(sendRuntimeRequest).mock.calls.length;
    edit("running");
    expect(sendRuntimeRequest).toHaveBeenCalledTimes(calls);
    expect(root().querySelector<HTMLElement>(".body")?.hidden).toBe(true);
    expect(root().querySelector(".submit-source")?.textContent).toBe("查词");
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, query: "running", word: "running" });
    submit(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    expect(dictionaryRequests().at(-1)).toEqual({ type: "LOOKUP_DICTIONARY", provider: "youdao", query: "running" });
    expect(source().value).toBe("running");
    expect(document.getElementById("first")?.textContent).toBe("example");
    expect(card().hidden).toBe(false);
  });
  it("translates an edited multiline source with Ctrl+Enter and lets ordinary Enter remain a newline", async () => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    edit("first line\nsecond line");
    const calls = vi.mocked(sendRuntimeRequest).mock.calls.length;
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true });
    source().dispatchEvent(enter); expect(enter.defaultPrevented).toBe(false);
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true, bubbles: true, composed: true }));
    expect(sendRuntimeRequest).toHaveBeenCalledTimes(calls);
    source().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, composed: true, cancelable: true }));
    await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
    expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH", texts: ["first line\nsecond line"] }));
    expect(source().value).toBe("first line\nsecond line");
    expect(card().dataset.mode).toBe("translation");
  });
  it("routes an edited sentence back to the selected dictionary when changed to one word", async () => {
    controller.update({ enabled: true, provider: "bing", style: "dot" });
    document.getElementById("first")!.textContent = "selected sentence.";
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".selection-translation")).not.toBeNull());
    edit("example"); submit();
    await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    expect(dictionaryRequests().at(-1)).toEqual({ type: "LOOKUP_DICTIONARY", provider: "bing", query: "example" });
    expect(card().dataset.mode).toBe("dictionary");
    expect(root().querySelector<HTMLSelectElement>("select")?.hidden).toBe(false);
  });
  it.each(["dictionary", "translation"])("does not overwrite an editor draft with a late %s result", async mode => {
    let finish!: (value: unknown) => void;
    if (mode === "translation") {
      document.getElementById("first")!.textContent = "old sentence.";
      vi.mocked(sendRuntimeRequest).mockResolvedValueOnce(translationSettings);
    }
    vi.mocked(sendRuntimeRequest).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await show(); open(); await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    edit("new selected sentence.");
    finish(mode === "dictionary" ? entry : { translations: ["旧译文"], cached: 0 });
    await Promise.resolve(); await Promise.resolve();
    expect(source().value).toBe("new selected sentence.");
    expect(root().querySelector<HTMLElement>(".body")?.hidden).toBe(true);
    expect(root().querySelector<HTMLElement>(".source-actions")?.hidden).toBe(false);
    submit(); await vi.waitFor(() => expect(root().querySelector(".selection-translation")?.textContent).toBe("翻译结果"));
  });
  it.each(["", "  ", "a".repeat(5001)])("blocks invalid editor text without sending a request", async value => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    const calls = vi.mocked(sendRuntimeRequest).mock.calls.length;
    edit(value); submit();
    expect(sendRuntimeRequest).toHaveBeenCalledTimes(calls);
    expect(source().getAttribute("aria-invalid")).toBe("true");
    expect(root().querySelector(".source-actions [role='alert']")?.textContent).not.toBe("");
    expect(card().hidden).toBe(false);
  });
  it("uses the current draft when switching dictionaries and keeps internal editor scrolling open", async () => {
    await show(); open(); await vi.waitFor(() => expect(root().querySelector(".meanings")).not.toBeNull());
    edit("running");
    source().dispatchEvent(new Event("scroll", { bubbles: true, composed: true }));
    expect(card().hidden).toBe(false);
    const provider = root().querySelector<HTMLSelectElement>("select")!;
    provider.value = "bing"; provider.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(dictionaryRequests().at(-1)).toEqual({ type: "LOOKUP_DICTIONARY", provider: "bing", query: "running" }));
  });
});

describe("selection target language", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["翻译", "划词"])("uses Korean definitions or translates a miss for %s", async query => {
    const { lookupDictionary } = await import("../src/background/dictionary");
    controller.update({ enabled: true, provider: "youdao", style: "dot" }, "ko");
    document.getElementById("first")!.textContent = query;
    vi.stubGlobal("fetch", async () => Response.json({ input: query, le: "ko",
      simple: { word: { phone: "pinyin" } },
      newhh: { dataList: [{ sense: [{ def: ["汉语释义"] }] }] },
      ...(query === "翻译" ? { ck: { word: [{ trs: [{ tr: [{ l: { i: ["번역하다"] } }] }] }] } } : {})
    }));
    vi.mocked(sendRuntimeRequest).mockImplementation(async request => {
      if (request.type === "LOOKUP_DICTIONARY") return lookupDictionary(request.provider, request.query, request.targetLang);
      if (request.type === "GET_SETTINGS") return { ...DEFAULT_SETTINGS, targetLang: "ko" };
      if (request.type === "TRANSLATE_BATCH") return { translations: ["단어 절단"], cached: 0 };
      return null;
    });
    await show(); open();
    await vi.waitFor(() => expect(card().dataset.mode).toBe(query === "翻译" ? "dictionary" : "translation"));
    expect(dictionaryRequests()).toEqual([{ type: "LOOKUP_DICTIONARY", provider: "youdao", query, targetLang: "ko" }]);
    expect(root().querySelector(".body")?.textContent).toContain(query === "翻译" ? "번역하다" : "단어 절단");
    expect(vi.mocked(sendRuntimeRequest).mock.calls.filter(([r]) => r.type === "TRANSLATE_BATCH")).toHaveLength(query === "翻译" ? 0 : 1);
  });

  it("discards a pending dictionary response when the target changes", async () => {
    const settings = { enabled: true, provider: "youdao", style: "dot" } as const;
    document.getElementById("first")!.textContent = "翻译";
    controller.update(settings, "ko");
    let finish!: (entry: DictionaryEntry) => void;
    vi.mocked(sendRuntimeRequest).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await show(); open();
    expect(dictionaryRequests()[0].targetLang).toBe("ko");
    controller.update(settings, "ja");
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...entry, meanings: [{ partOfSpeech: "", definition: "翻訳する" }] });
    await show(); open();
    await vi.waitFor(() => expect(root().querySelector(".meanings")?.textContent).toBe("翻訳する"));
    finish({ ...entry, meanings: [{ partOfSpeech: "", definition: "번역하다" }] });
    await Promise.resolve();
    expect(root().querySelector(".meanings")?.textContent).toBe("翻訳する");
    expect(dictionaryRequests().map(request => request.targetLang)).toEqual(["ko", "ja"]);
  });

  it.each([["apple", "ko"], ["翻译", "zh-TW"]])("skips unsupported lookup for %s → %s", async (query, targetLang) => {
    controller.update({ enabled: true, provider: "youdao", style: "dot", queryMode: "dictionary-first" }, targetLang);
    document.getElementById("first")!.textContent = query;
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...DEFAULT_SETTINGS, targetLang });
    await show(); open();
    await vi.waitFor(() => expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSLATE_BATCH", targetLang })));
    expect(dictionaryRequests()).toHaveLength(0);
  });
});

describe("explicit selection source language", () => {
  const settings = { enabled: true, provider: "youdao", style: "dot" } as const;

  it.each([
    ["Gift", "de", "en"], ["手紙", "ja", "en"], ["翻译", "en", "ko"],
    ["苹果", "en", "zh-CN"], ["apple", "zh-CN", "en"], ["слово", "en", "zh-CN"]
  ])("translates %s with the configured %s → %s pair", async (query, sourceLang, targetLang) => {
    controller.update(settings, targetLang, sourceLang);
    document.getElementById("first")!.textContent = query;
    vi.mocked(sendRuntimeRequest).mockResolvedValueOnce({ ...DEFAULT_SETTINGS, sourceLang, targetLang });
    await show(); open();
    await vi.waitFor(() => expect(sendRuntimeRequest).toHaveBeenCalledWith(expect.objectContaining({
      type: "TRANSLATE_BATCH", texts: [query], sourceLang, targetLang
    })));
    expect(dictionaryRequests()).toHaveLength(0);
  });

  it.each([
    ["Gift", "en", "en"], ["apple", "en", "zh-CN"], ["翻译", "zh-CN", "ko"], ["翻譯", "zh-TW", "en"]
  ])("keeps dictionary support for %s with %s → %s", async (query, sourceLang, targetLang) => {
    controller.update(settings, targetLang, sourceLang);
    document.getElementById("first")!.textContent = query;
    await show(); open();
    expect(dictionaryRequests()).toEqual([{ type: "LOOKUP_DICTIONARY", provider: "youdao", query, sourceLang,
      ...(targetLang === "zh-CN" ? {} : { targetLang }) }]);
    controller.update(settings, targetLang, "auto");
    expect(card().hidden).toBe(true);
  });
});
