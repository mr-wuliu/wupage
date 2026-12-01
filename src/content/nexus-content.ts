export const NEXUS_COMMENT_SELECTOR = ".comment-content-text";

export function isNexusModsDocument(document: Document): boolean {
  const hostname = document.location?.hostname;
  return hostname === "nexusmods.com" || hostname?.endsWith(".nexusmods.com") === true;
}

export function nexusCommentBody(element: Element): Element | null {
  return isNexusModsDocument(element.ownerDocument) ? element.closest(NEXUS_COMMENT_SELECTOR) : null;
}
