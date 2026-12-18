import { HEADING_SELECTOR } from "./text-flow";
import { queryTranslationElements, textContainer } from "./dom-roots";
import type { RenderMode } from "./text-blocks";
import {
  TRANSLATION_CLASS, PENDING_CLASS, TRANSLATED_ATTR, TARGET_ATTR, TRANSLATION_TARGET_ATTR, findTargetTranslations
} from "./translation-markup";
import { applyTranslationTextAppearance } from "./translation-appearance";
import { insertBlockTranslation } from "./translation-placement";

const pendingById = new Map<string, HTMLElement>();

export function insertPending(anchor: Text, id: string, mode: RenderMode): void {
  removePendingForId(id);
  const pending = createPendingElement(id, mode);
  const parent = textContainer(anchor);
  if (parent) applyTranslationTextAppearance(pending, parent, "bilingual");
  if (mode === "block" && anchor.parentElement?.matches(HEADING_SELECTOR)) insertBlockTranslation(anchor.parentElement, pending);
  else anchor.after(pending);
}

export function createPendingElement(id: string, mode: RenderMode): HTMLElement {
  const element = document.createElement("span");
  element.className = `${TRANSLATION_CLASS} ${PENDING_CLASS}`;
  element.dataset.wupageMode = mode;
  element.dataset.wupagePendingId = id;
  element.setAttribute("lang", "translated");
  element.setAttribute("aria-hidden", "true");
  element.append(document.createElement("span"));
  pendingById.set(id, element);
  return element;
}

export function removePendingForId(id: string): void {
  const pending = pendingById.get(id);
  if (!pending) return;
  pendingById.delete(id);
  // Hosts can clone an in-flight paragraph when recycling virtualized rows.
  const nodes = pending.isConnected ? [pending] : [pending, ...queryTranslationElements<HTMLElement>(
    `.${PENDING_CLASS}[data-wupage-pending-id="${id}"]`)];
  for (const node of nodes) {
    const parent = node.parentElement;
    const targetId = node.getAttribute(TRANSLATION_TARGET_ATTR);
    node.remove();
    if (parent && !parent.querySelector(`.${TRANSLATION_CLASS}`)) {
      parent.removeAttribute(TRANSLATED_ATTR);
    }
    if (targetId && !findTargetTranslations(targetId).length) {
      const target = queryTranslationElements(`[${TARGET_ATTR}="${targetId}"]`)[0];
      target?.removeAttribute(TRANSLATED_ATTR);
      target?.removeAttribute(TARGET_ATTR);
    }
  }
}


export function forgetPendingElements(): void {
  pendingById.clear();
}

export function removeAllPendingElements(): void {
  for (const id of pendingById.keys()) removePendingForId(id);
}
