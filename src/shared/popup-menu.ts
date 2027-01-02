import { t } from "./i18n";
export const POPUP_MENU_GROUPS = [
  { id: "features", get label() { return t("featureToggles"); } }, { id: "translation", get label() { return t("translationActions"); } },
  { id: "tools", get label() { return t("tools"); } }, { id: "links", get label() { return t("links"); } }
] as const;
export const POPUP_MENU_ITEMS = [
  { id: "quickTranslate", get label() { return t("quickTranslateBox"); }, group: "features" },
  { id: "contextMenuTranslation", get label() { return t("contextMenu"); }, group: "features" },
  { id: "floatingBall", get label() { return t("floatingButton"); }, group: "features" },
  { id: "selectionTranslation", get label() { return t("selectionTranslation"); }, group: "features" },
  { id: "imageTranslation", get label() { return t("imageTranslation"); }, group: "features" },
  { id: "videoTranslation", get label() { return t("videoSubtitles"); }, group: "features" },
  { id: "pageToggle", get label() { return t("translatePage"); }, group: "translation" },
  { id: "paragraphMode", get label() { return t("paragraphTranslation"); }, group: "translation" },
  { id: "openPdfWorkspace", get label() { return t("openPdf"); }, group: "tools" },
  { id: "openVocabulary", get label() { return t("vocabularyBook"); }, group: "tools" },
  { id: "debug", label: "Debug", group: "tools" },
  { id: "clearCache", get label() { return t("clearCache"); }, group: "tools" },
  { id: "openGithub", label: "GitHub", group: "links" },
  { id: "openWebsite", get label() { return t("website"); }, group: "links" },
  { id: "openSupport", get label() { return t("supportProject"); }, group: "links" }
] as const;
export type PopupMenuItem = typeof POPUP_MENU_ITEMS[number]["id"];
export const POPUP_MENU_LINKS: readonly PopupMenuItem[] = ["openGithub", "openWebsite", "openSupport"];
export const isPopupMenuLink = (id: PopupMenuItem): boolean => POPUP_MENU_LINKS.includes(id);
export interface PopupMenuLayout { order: PopupMenuItem[]; hidden: PopupMenuItem[]; rows: PopupMenuItem[][] }
export const DEFAULT_POPUP_MENU: PopupMenuLayout = {
  order: POPUP_MENU_ITEMS.map(item => item.id), hidden: [],
  rows: [["quickTranslate"], ["contextMenuTranslation", "floatingBall"], ["selectionTranslation", "imageTranslation"], ["videoTranslation"],
    ["pageToggle", "paragraphMode"], ["openPdfWorkspace", "openVocabulary"], ["debug", "clearCache"]]
};

/** Recover the exact former layout when importing settings without explicit rows. */
function legacyRows(order: PopupMenuItem[]): PopupMenuItem[][] {
  const rows: PopupMenuItem[][] = [];
  let run: PopupMenuItem[] = [];
  const finish = () => { for (let i = 0; i < run.length; i += 2) rows.push(run.slice(i, i + 2)); run = []; };
  for (const id of order) {
    if (id === "quickTranslate" || id === "videoTranslation" || id === "openPdfWorkspace" || id === "openVocabulary") { finish(); rows.push([id]); }
    else run.push(id);
  }
  finish(); return rows;
}

/** Quick translate is a full-width card and always keeps a row of its own. */
function splitQuickTranslate(rows: PopupMenuItem[][]): PopupMenuItem[][] {
  const result: PopupMenuItem[][] = [];
  for (const row of rows) {
    if (!row.includes("quickTranslate") || row.length === 1) { result.push(row); continue; }
    const others = row.filter(id => id !== "quickTranslate");
    const quickFirst = row[0] === "quickTranslate";
    const chunks: PopupMenuItem[][] = [];
    for (let i = 0; i < others.length; i += 2) chunks.push(others.slice(i, i + 2));
    const quickRow: PopupMenuItem[] = ["quickTranslate"];
    result.push(...(quickFirst ? [quickRow, ...chunks] : [...chunks, quickRow]));
  }
  return result;
}

export function normalizePopupMenu(value: unknown): PopupMenuLayout {
  const input = value && typeof value === "object" ? value as Partial<PopupMenuLayout> : {};
  const known = new Set<string>(DEFAULT_POPUP_MENU.order);
  const valid = (list: unknown): PopupMenuItem[] => Array.isArray(list)
    ? [...new Set(list.filter((id): id is PopupMenuItem => typeof id === "string" && known.has(id)))] : [];
  const requested = valid(input.order);
  const order = [...requested, ...DEFAULT_POPUP_MENU.order.filter(id => !requested.includes(id))];
  // Quick translate is controlled by its popup setting, not by the menu layout.
  const hidden: PopupMenuItem[] = valid(input.hidden).filter(id => id !== "quickTranslate");
  const sortable = order.filter(id => !isPopupMenuLink(id) && !hidden.includes(id));
  const usesDefaultOrder = requested.length === DEFAULT_POPUP_MENU.order.length
    && requested.every((id, index) => id === DEFAULT_POPUP_MENU.order[index]);
  const rows: PopupMenuItem[][] = [], seen = new Set<PopupMenuItem>();
  if (Array.isArray(input.rows)) {
    for (const row of input.rows) {
      const ids = valid(row).filter(id => sortable.includes(id) && !seen.has(id));
      ids.forEach(id => seen.add(id));
      for (let i = 0; i < ids.length; i += 2) rows.push(ids.slice(i, i + 2));
    }
  }
  const usesDefaultRows = !Array.isArray(input.rows) && (requested.length === 0 || usesDefaultOrder);
  if (usesDefaultRows) {
    const defaultRows = DEFAULT_POPUP_MENU.rows
      .map(row => row.filter(id => sortable.includes(id)))
      .filter(row => row.length > 0);
    defaultRows.forEach(row => row.forEach(id => seen.add(id)));
    rows.push(...defaultRows);
  }
  rows.push(...legacyRows(sortable.filter(id => !seen.has(id))));
  const explicitlyPlacedQuick = usesDefaultRows
    || (Array.isArray(input.order) && input.order.includes("quickTranslate"))
    || (Array.isArray(input.rows) && input.rows.some(row => Array.isArray(row) && row.includes("quickTranslate")));
  if (!explicitlyPlacedQuick && !hidden.includes("quickTranslate")) {
    const quickRow = rows.findIndex(row => row.includes("quickTranslate"));
    if (quickRow >= 0) rows.splice(quickRow, 1);
    rows.unshift(["quickTranslate"]);
  }
  const explicitlyPlacedVocabulary = usesDefaultRows
    || (Array.isArray(input.order) && input.order.includes("openVocabulary"))
    || (Array.isArray(input.rows) && input.rows.some(row => Array.isArray(row) && row.includes("openVocabulary")));
  if (!explicitlyPlacedVocabulary && !hidden.includes("openVocabulary")) {
    const vocabularyRow = rows.findIndex(row => row.includes("openVocabulary"));
    if (vocabularyRow >= 0) {
      const [row] = rows.splice(vocabularyRow, 1);
      const pdfRow = rows.findIndex(item => item.includes("openPdfWorkspace"));
      const toolsRow = rows.findIndex(item => item.includes("debug") || item.includes("clearCache"));
      rows.splice(pdfRow >= 0 ? pdfRow + 1 : toolsRow >= 0 ? toolsRow : rows.length, 0, row);
    }
  }
  const finalRows = splitQuickTranslate(rows);
  return { rows: finalRows, hidden, order: [...finalRows.flat(), ...order.filter(id => hidden.includes(id) && !isPopupMenuLink(id)), ...POPUP_MENU_LINKS] };
}

/** Preserve controls, handlers and capability visibility while applying explicit row geometry. */
export function applyPopupMenuLayout(root: ParentNode, value: unknown): void {
  const layout = normalizePopupMenu(value), hidden = new Set(layout.hidden);
  const grid = root.querySelector<HTMLElement>("[data-popup-menu-grid]");
  if (!grid) return;
  const nodes = new Map([...root.querySelectorAll<HTMLElement>("[data-popup-menu-item]")]
    .map(node => [node.dataset.popupMenuItem as PopupMenuItem, node]));
  const items = layout.order.filter(id => !isPopupMenuLink(id)).map(id => nodes.get(id)).filter((node): node is HTMLElement => !!node);
  for (const [index, node] of items.entries()) {
    const before = grid.children[index];
    if (node !== before) grid.insertBefore(node, before ?? null);
  }
  for (const [id, node] of nodes) {
    node.toggleAttribute("data-popup-menu-hidden", hidden.has(id));
  }
  const rows = layout.rows.map(row => row.map(id => nodes.get(id)).filter((node): node is HTMLElement => !!node && !node.hidden));
  const wide = new Set(rows.filter(row => row.length === 1).flat());
  for (const node of nodes.values()) node.toggleAttribute("data-popup-menu-wide", wide.has(node));
  const gridHidden = !rows.some(row => row.length);
  if (grid.hidden !== gridHidden) grid.hidden = gridHidden;
  const footer = root.querySelector<HTMLElement>("[data-popup-menu-footer]");
  if (footer) {
    const links = POPUP_MENU_LINKS.map(id => nodes.get(id)).filter((node): node is HTMLElement => !!node);
    for (const [index, node] of links.entries()) {
      const before = footer.children[index];
      if (node !== before) footer.insertBefore(node, before ?? null);
    }
    const footerHidden = !links.some(node => !node.hidden && !node.hasAttribute("data-popup-menu-hidden"));
    if (footer.hidden !== footerHidden) footer.hidden = footerHidden;
  }
}
