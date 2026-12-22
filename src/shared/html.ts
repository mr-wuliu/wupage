import { isLocalHtmlUrl } from "./file-access";

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

export function query<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

/** Escape plain text for HTML text nodes and quoted attributes. */
export function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function isHtmlDocument(doc: Document = document): boolean {
  return doc.contentType === "text/html" || doc.contentType === "application/xhtml+xml";
}

/** Web pages also support browser-generated image/text viewers. Local files are text translation only. */
export function supportsHtmlContent(doc: Document = document): boolean {
  if (doc.URL.startsWith("file:") && (!isLocalHtmlUrl(doc.URL) || !isHtmlDocument(doc))) return false;
  return doc.createElement("div").namespaceURI === HTML_NAMESPACE;
}

/** Parse extension-owned markup as HTML, including when the host is XHTML. Not a sanitizer. */
export function htmlFragment(markup: string, doc: Document = document): DocumentFragment {
  const parser = doc.contentType === "text/html" ? doc : doc.implementation.createHTMLDocument("");
  const template = parser.createElement("template");
  template.innerHTML = markup;
  return parser === doc ? template.content : doc.importNode(template.content, true);
}

export function setHtmlContent(target: Element | ShadowRoot, markup: string): void {
  if (target.ownerDocument.contentType === "text/html") target.innerHTML = markup;
  else target.replaceChildren(htmlFragment(markup, target.ownerDocument));
}
