// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupLocalModelControl } from "../src/local/control";
import { LOCAL_MODELS, modelBytes } from "../src/local/models";
import type { RuntimeRequest } from "../src/shared/types";

afterEach(() => { window.dispatchEvent(new Event("pagehide")); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

describe("local model resource and download controls", () => {
  it("stops checking idle or hidden models and resumes a visible download", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const container = document.body.appendChild(document.createElement("div"));
    let downloading: string | undefined;
    const sendMessage = vi.fn(async () => ({ ok: true, data: { models: [], downloading } }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const dispose = setupLocalModelControl(container, "ja", "zh-CN");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendMessage).toHaveBeenCalledOnce();
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    downloading = "ja-en";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendMessage).toHaveBeenCalledOnce();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(sendMessage).toHaveBeenCalledTimes(3);
    downloading = undefined;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendMessage).toHaveBeenCalledTimes(4);
    dispose();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(sendMessage).toHaveBeenCalledTimes(4);
  });

  it("discloses resources and required pivot models before the user explicitly starts downloading", async () => {
    const container = document.createElement("div"); document.body.append(container);
    const models = LOCAL_MODELS.map((model) => ({ id: model.id, state: "missing", downloaded: 0, total: modelBytes(model) }));
    const sendMessage = vi.fn(async (request: RuntimeRequest) => {
      if (request.type === "INSTALL_LOCAL_MODEL") return { ok: true, data: null };
      return { ok: true, data: { models } };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const dispose = setupLocalModelControl(container, "ja", "zh-CN");
    const button = container.querySelector<HTMLButtonElement>("[data-local='download']")!;
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(container.textContent).toContain("额外下载");
    expect(container.textContent).toContain("CPU");
    expect(container.textContent).toContain("数百 MB");
    expect(container.textContent).toContain("日语 → 英语 + 英语 → 简体中文");
    expect(container.querySelector<HTMLSelectElement>("select")!.value).toBe("ja-en");
    expect(sendMessage.mock.calls.every(([request]) => request.type === "GET_LOCAL_MODEL_STATUS")).toBe(true);
    button.click();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: "INSTALL_LOCAL_MODEL", modelId: "ja-en" }));
    dispose();
  });
  it("selects models for the requested target language when the source is automatic", () => {
    const container = document.createElement("div"); document.body.append(container);
    vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ ok: true, data: { models: [] } }) } });
    setupLocalModelControl(container, "auto", "en");
    expect(container.querySelector<HTMLSelectElement>("select")!.value).toBe("zh-Hans-en");
  });
});
