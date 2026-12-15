import { runtimeErrorResponse } from "../shared/errors";
import { readParagraphMode } from "../shared/paragraph-mode";
import type { RuntimeRequest, RuntimeResponse } from "../shared/types";
import { addRuntimeMessageListener, sendRuntimeRequest } from "./runtime";

type PageHandler = (request: RuntimeRequest) => Promise<unknown>;

// The two manifest scripts share the extension's isolated world for this document.
// Keeping the request here lets the popup close without losing the user's action.
const scope = globalThis as typeof globalThis & { __wupagePageReady?: (handle: PageHandler) => void };

function listen(handle: PageHandler): void {
  addRuntimeMessageListener((request, _sender, respond) => {
    if (!request.type || request.type.startsWith("FRAME_")) return;
    void handle(request).then((data): RuntimeResponse => ({ ok: true, data }), runtimeErrorResponse).then(respond);
    return true;
  });
}

/** Answer popup probes at document_start without initializing the DOM-dependent features. */
export function installPageStartup(): void {
  let handler: PageHandler | undefined;
  let pending: { request: RuntimeRequest; result: Promise<unknown>; resolve: (value: unknown) => void } | undefined;
  let restored = false;
  const cancel = () => {
    pending?.resolve({ cancelled: true });
    pending = undefined;
  };
  window.addEventListener("pagehide", cancel);
  const ready = new Promise<PageHandler>(resolve => {
    scope.__wupagePageReady = handle => {
      delete scope.__wupagePageReady;
      window.removeEventListener("pagehide", cancel);
      handler = handle;
      resolve(handle);
      if (pending) pending.resolve(handle(pending.request));
      // Tell automatic translation about an explicit stop before it evaluates the site.
      else if (restored) void handle({ type: "CLEAR_TRANSLATION" }).catch(() => {});
      pending = undefined;
    };
  });
  listen(async request => {
    if (handler) return handler(request);
    if (request.type === "GET_PARAGRAPH_MODE") return { enabled: await readParagraphMode() };
    if (request.type === "SET_PARAGRAPH_MODE") return sendRuntimeRequest(request);
    if (request.type === "GET_TRANSLATION_STATE") return { translated: !!pending, waitingForPage: true };

    const toggle = request.type === "EXECUTE_TRANSLATION_SHORTCUT" && request.command === "toggle-page-translation";
    if (request.type === "CLEAR_TRANSLATION" || (toggle && pending)) {
      cancel();
      restored = true;
      return toggle ? { handled: true } : { cleared: true };
    }
    if (request.type === "TRANSLATE_PAGE" || toggle) {
      restored = false;
      if (!pending) {
        let resolve!: (value: unknown) => void;
        const result = new Promise<unknown>(done => { resolve = done; });
        pending = { request, result, resolve };
      }
      if (toggle) {
        await pending.result;
        return { handled: true };
      }
      // A popup joining a shortcut needs the translation result, not just an acknowledgement.
      pending.request = request;
      return pending.result;
    }
    return (await ready)(request);
  });
}

export function connectPageMessages(handle: PageHandler): void {
  if (scope.__wupagePageReady) scope.__wupagePageReady(handle);
  else listen(handle);
}
