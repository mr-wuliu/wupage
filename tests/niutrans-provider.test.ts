import { afterEach, describe, expect, it, vi } from "vitest";
import { createProvider } from "../src/background/providers";
import { translateWithSettings } from "../src/background/translation";
import { TranslationResponseError } from "../src/background/translation-response";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import type { NiuTransConfig } from "../src/shared/types";

const config: NiuTransConfig = { type: "niutrans", id: "niutrans", label: "小牛翻译", apiKey: " test-key+& " };
const request = { texts: ["Hello & welcome", "1 + 2 = 3?"], sourceLang: "auto", targetLang: "zh-CN" };
const response = (tgt_text: unknown) => Response.json({ tgt_text });
afterEach(() => vi.unstubAllGlobals());

describe("NiuTrans text API", () => {
  it("sends only the selected source texts in a form POST and keeps the key out of the URL", async () => {
    const fetch = vi.fn().mockResolvedValue(response("欢迎\r\n1 + 2 = 3？"));
    vi.stubGlobal("fetch", fetch);
    const settings = { ...DEFAULT_SETTINGS, activeProviderId: config.id, providers: [config], cacheEnabled: false };
    await expect(translateWithSettings(settings, { ...request, context: "Page summary" }))
      .resolves.toEqual({ translations: ["欢迎", "1 + 2 = 3？"], cached: 0 });
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.niutrans.com/NiuTransServer/translation");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    expect(Object.fromEntries(new URLSearchParams(init.body))).toEqual({
      apikey: "test-key+&", from: "auto", to: "zh", src_text: request.texts.join("\n")
    });
  });

  it.each([
    ["zh-TW", "en-US", "cht", "en"], ["en", "zh-TW", "en", "cht"],
    ["zh-CN", "zh-Hant", "zh", "cht"], [undefined, "ja", "auto", "ja"]
  ])("maps %s to %s", async (sourceLang, targetLang, from, to) => {
    const fetch = vi.fn().mockResolvedValue(response("translated"));
    vi.stubGlobal("fetch", fetch);
    await createProvider(config).translateBatch({ texts: ["original"], sourceLang, targetLang: targetLang! });
    expect(Object.fromEntries(new URLSearchParams(fetch.mock.calls[0][1].body))).toMatchObject({ from, to });
  });

  it("counts separators against the limit and keeps multiline items intact", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response("一\n二")).mockResolvedValueOnce(response("三"))
      .mockResolvedValueOnce(response("四\n五")).mockResolvedValueOnce(response("六"));
    vi.stubGlobal("fetch", fetch);
    const texts = ["A".repeat(4998), "B", "C", "D\nE", "F"];
    await expect(createProvider(config).translateBatch({ ...request, texts })).resolves.toEqual(["一", "二", "三", "四\n五", "六"]);
    expect(fetch.mock.calls.map(([, init]) => new URLSearchParams(init.body).get("src_text")))
      .toEqual([texts.slice(0, 2).join("\n"), "C", "D\nE", "F"]);
  });

  it("lets the translation pipeline split long paragraphs and restore protected markers", async () => {
    const settings = { ...DEFAULT_SETTINGS, activeProviderId: config.id, providers: [config], cacheEnabled: false };
    const fetch = vi.fn().mockResolvedValueOnce(response("开头")).mockResolvedValueOnce(response("结尾"));
    vi.stubGlobal("fetch", fetch);
    const texts = ["A".repeat(5000) + " ⟪WUPAGE0⟫ end"];
    const result = await translateWithSettings(settings, { ...request, texts, preservePlaceholders: true });
    expect(result.translations).toEqual(["开头 ⟪WUPAGE0⟫ 结尾"]);
    expect(fetch.mock.calls.map(([, init]) => new URLSearchParams(init.body).get("src_text")))
      .toEqual(["A".repeat(5000), "end"]);
  });

  it("validates the key and every item before making billable requests", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(createProvider({ ...config, apiKey: " " }).translateBatch(request)).rejects.toThrow("API Key");
    const provider = createProvider(config);
    expect(provider.maxTextLength).toBe(5000);
    await expect(provider.translateBatch({ ...request, texts: ["first", "a".repeat(5001)] }))
      .rejects.toMatchObject({ errorCode: "input-too-long" });
    await expect(provider.translateBatch({ ...request, texts: [] })).resolves.toEqual([]);
    await expect(provider.translateBatch({ ...request, sourceLang: "zh-CN" })).resolves.toEqual(request.texts);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops sending groups when the request is cancelled", async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async () => { controller.abort(); return response("一\n二"); });
    vi.stubGlobal("fetch", fetch);
    await expect(createProvider(config).translateBatch({ ...request, texts: ["one\ntwo", "three"] }, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    [10001, "rate-limited"], ["10003", "input-too-long"], ["13001", "service-rejected"],
    ["13002", "service-rejected"], ["13007", "unsupported-language"], ["13008", "service-unavailable"],
    ["000000", "request-rejected"], ["key-leak", "request-rejected"]
  ])("maps API error %s without echoing credentials", async (error_code, errorCode) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error_code, error_msg: "key-leak", apikey: "key-leak" })));
    await expect(createProvider(config).translateBatch(request)).rejects.toMatchObject({
      errorCode, message: expect.not.stringContaining("key-leak")
    });
  });

  it("parses JSON served as text/html but rejects actual HTML", async () => {
    const mislabeled = (body: string) => new Response(body, { headers: { "Content-Type": "text/html; charset=UTF-8" } });
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(mislabeled(JSON.stringify({ tgt_text: "你好\n欢迎" })))
      .mockResolvedValueOnce(mislabeled(JSON.stringify({ error_code: "13002", apikey: "", src_text: "" })))
      .mockResolvedValueOnce(mislabeled("<html>login</html>")));
    const provider = createProvider(config);
    await expect(provider.translateBatch(request)).resolves.toEqual(["你好", "欢迎"]);
    await expect(provider.translateBatch(request)).rejects.toMatchObject({ errorCode: "service-rejected" });
    await expect(provider.translateBatch(request)).rejects.toMatchObject({ errorCode: "protocol-changed" });
  });

  it("preserves text already in the detected target language", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error_code: "13005" })));
    await expect(createProvider(config).translateBatch({ ...request, texts: ["你好"] })).resolves.toEqual(["你好"]);
  });

  it("propagates Retry-After without retrying a rejected request", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("key-leak", { status: 429, headers: { "Retry-After": "3" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(createProvider(config).translateBatch(request)).rejects.toMatchObject({
      errorCode: "rate-limited", retryAfterMs: 3000, message: expect.not.stringContaining("key-leak")
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([undefined, 42, "only one", "first\n ", "extra\nsecond\nthird"])("rejects malformed results (%s)", async result => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(result)));
    await expect(createProvider(config).translateBatch(request)).rejects.toBeInstanceOf(TranslationResponseError);
  });
});
