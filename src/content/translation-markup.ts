import { queryTranslationElements } from "./dom-roots";

export const TRANSLATION_CLASS = "wupage-translation";
export const PENDING_CLASS = "wupage-translation-pending";
export const TRANSLATED_ATTR = "data-wupage-translated";
export const TARGET_ATTR = "data-wupage-target-id";
export const TRANSLATION_TARGET_ATTR = "data-wupage-translation-target";
export const REPLACED_SOURCE_CLASS = "wupage-replaced-source";
export const STABLE_REPLACEMENT_CLASS = "wupage-stable-replacement";
export const STABLE_SOURCE_CLASS = "wupage-stable-source";
let targetIdCounter = 0;

export function ensureTranslationTarget(element: Element): string {
  const existing = element.getAttribute(TARGET_ATTR);
  if (existing) return existing;
  const id = `wupage-target-${Date.now()}-${targetIdCounter++}`;
  element.setAttribute(TARGET_ATTR, id);
  return id;
}

export function findTargetTranslations(targetId: string): Element[] {
  return queryTranslationElements(`[${TRANSLATION_TARGET_ATTR}]`).filter(
    (node) => node.getAttribute(TRANSLATION_TARGET_ATTR) === targetId
  );
}
