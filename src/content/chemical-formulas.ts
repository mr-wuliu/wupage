// Only compact indices and charges are immutable. Superscript links, labels
// and other prose still belong to the regular inline translation plan.
export function isNotationScript(element: Element): boolean {
  if (element.localName !== "sub" && element.localName !== "sup") return false;
  const value = element.textContent?.trim() ?? "";
  if (!/^[+−–±\d.·•-]{1,12}$/u.test(value)) return false;
  // A number before an element can be an isotope. Leave ordinary trailing
  // superscript numbers (footnotes, references, powers) in their own scope.
  if (element.localName === "sup" && /^\d+$/u.test(value)
    && !/^[A-Z][a-z]?(?![a-z])/u.test(element.nextSibling?.textContent ?? "")) return false;
  return !element.matches("[role],[tabindex],[onclick],[contenteditable]")
    && !element.querySelector(":not(span,i,b,em,strong),[hidden],[aria-hidden],[onclick],[tabindex]");
}

export interface FormulaText {
  text: string;
  formulas?: ReadonlyMap<string, string>;
}

const MARKER = /⟪WUPAGE\d+⟫/gu;
// Each index already has a protected marker. Match element symbols joined by
// indices, bonds, parenthesized groups or a hydrate dot with a coefficient.
const PART = `(?:[A-Z][a-z]?|${MARKER.source})`;
const GROUP = String.raw`(?:${PART}|\(${PART}+\)|\[${PART}+\])`;
const FORMULA = new RegExp(String.raw`(?<![A-Za-z])${GROUP}(?:(?:[–—−=≡-]|·\d*)?${GROUP})*(?![a-z])`, "gu");

export function protectChemicalFormulas(text: string, tokens: readonly { marker: string; script?: boolean }[]): FormulaText {
  if (!tokens.some(token => token.script)) return { text };
  const scripts = new Set(tokens.filter(token => token.script).map(token => token.marker));
  const formulas = new Map<string, string>();
  const masked = text.replace(FORMULA, formula => {
    const markers = formula.match(MARKER);
    if (!markers || !markers.every(marker => scripts.has(marker)) || !/[A-Z]/u.test(formula.replace(MARKER, ""))) return formula;
    // Keep the first original ID. Other indices travel with it, even if the
    // provider reorders repeated formulas or retries prose in fragments.
    formulas.set(markers[0], formula);
    return markers[0];
  });
  return { text: masked, formulas };
}

export function expandChemicalFormulas(text: string, { formulas }: FormulaText): string {
  return formulas?.size ? text.replace(MARKER, marker => formulas.get(marker) ?? marker) : text;
}
