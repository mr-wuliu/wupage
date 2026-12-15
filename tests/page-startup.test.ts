// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectPageMessages, installPageStartup } from "../src/content/page-startup";
import type { addRuntimeMessageListener } from "../src/content/runtime";
import { PARAGRAPH_MODE_KEY } from "../src/shared/paragraph-mode";
import type { RuntimeRequest, RuntimeResponse } from "../src/shared/types";

describe("messages before the page translation script loads", () => {
  let receive: Parameters<typeof addRuntimeMessageListener>[0];
  const send = (request: RuntimeRequest) => new Promise<RuntimeResponse>(resolve => {
    expect(receive(request, {}, resolve)).toBe(true);
  });

  beforeEach(() => {
    vi.stubGlobal("chrome", {
      runtime: {
        id: "test",
        onMessage: { addListener: vi.fn(listener => { receive = listener; }) },
        sendMessage: vi.fn(async () => ({ ok: true, data: { enabled: false } }))
      },
      storage: { local: { get: async () => ({ [PARAGRAPH_MODE_KEY]: true }) } }
    });
    installPageStartup();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps probes responsive, merges early starts and returns the actual translation result", async () => {
    expect(receive({ type: "FRAME_IDENTIFY" }, {}, vi.fn())).toBeUndefined();
    expect(await send({ type: "GET_PARAGRAPH_MODE" })).toMatchObject({ data: { enabled: true } });
    expect(await send({ type: "SET_PARAGRAPH_MODE", enabled: false })).toMatchObject({ data: { enabled: false } });
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: "SET_PARAGRAPH_MODE", enabled: false });
    expect(await send({ type: "GET_TRANSLATION_STATE" })).toEqual({
      ok: true, data: { translated: false, waitingForPage: true }
    });
    const first = send({ type: "TRANSLATE_PAGE" });
    const second = send({ type: "TRANSLATE_PAGE" });
    expect(await send({ type: "GET_TRANSLATION_STATE" })).toMatchObject({ data: { translated: true, waitingForPage: true } });
    const handle = vi.fn(async () => ({ translated: 3 }));
    connectPageMessages(handle);
    expect(await first).toEqual({ ok: true, data: { translated: 3 } });
    expect(await second).toEqual(await first);
    expect(handle).toHaveBeenCalledExactlyOnceWith({ type: "TRANSLATE_PAGE" });
    await send({ type: "CLEAR_TRANSLATION" });
    expect(handle).toHaveBeenLastCalledWith({ type: "CLEAR_TRANSLATION" });
    expect(chrome.runtime.onMessage.addListener).toHaveBeenCalledOnce();
  });

  it("cancels immediately and permits a fresh start without hiding an eventual service error", async () => {
    const first = send({ type: "TRANSLATE_PAGE" });
    expect(await send({ type: "CLEAR_TRANSLATION" })).toEqual({ ok: true, data: { cleared: true } });
    expect(await first).toMatchObject({ data: { cancelled: true } });
    expect(await send({ type: "GET_TRANSLATION_STATE" })).toMatchObject({ data: { translated: false } });
    const second = send({ type: "TRANSLATE_PAGE" });
    const handle = vi.fn().mockRejectedValue(new Error("Translation failed"));
    connectPageMessages(handle);
    expect(await second).toEqual({ ok: false, error: "Translation failed" });
    expect(handle).toHaveBeenCalledOnce();
  });

  it("does not resume a cancelled start when the document is restored", async () => {
    const result = send({ type: "TRANSLATE_PAGE" });
    window.dispatchEvent(new Event("pagehide"));
    const handle = vi.fn();
    connectPageMessages(handle);
    expect(await result).toMatchObject({ data: { cancelled: true } });
    expect(handle).not.toHaveBeenCalled();
  });

  it("allows a second context menu toggle to cancel the first before startup", async () => {
    const toggle = { type: "EXECUTE_TRANSLATION_SHORTCUT", command: "toggle-page-translation" } as const;
    const first = send(toggle);
    expect(await send(toggle)).toMatchObject({ data: { handled: true } });
    expect(await first).toMatchObject({ data: { handled: true } });
    const handle = vi.fn(async () => ({ cleared: true }));
    connectPageMessages(handle);
    expect(handle).toHaveBeenCalledExactlyOnceWith({ type: "CLEAR_TRANSLATION" });
  });
});
