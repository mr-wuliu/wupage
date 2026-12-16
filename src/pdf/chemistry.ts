import type { PdfFormula, PdfTextMeasure } from "./math";
import type { PdfTextItemLike } from "./model";
import { itemSize as size, sliceTextItem } from "./text-metrics";

const ELEMENTS = new Set((
  "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr " +
  "Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu " +
  "Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg " +
  "Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og"
).split(" "));
const ATOM = "[A-Z][a-z]?[0-9₀-₉]*";
const GROUP = "(?:" + ATOM + "|\\((?:" + ATOM + ")+\\)[0-9₀-₉]+)";
const COMPONENT = "(?:[α-δ][-–])?" + GROUP + "+";
const BOND = "[-‐‑–—−=≡]";
const SITE = "η[0-9¹²³⁴⁵⁶]+-(?:\\([A-Z][a-z]?\\)|[A-Z][a-z]?)";
const SUPPORT = /([A-Z][a-z])\/(?:[A-Z]{2,4}|[α-δ][-–])/u;
const ARROW = /[→⇌⇄↔⟶⟷]/u;
const SPECIES = "[0-9]*[A-Z][A-Z0-9₀-₉]*[*•]?";
const SIDE = SPECIES + "(?:\\s*\\+\\s*" + SPECIES + ")*";
const FORMULA = new RegExp("(?<![a-zA-Z0-9])(?:" +
  SIDE + "\\s*" + ARROW.source + "\\s*" + SIDE +
  "|" + SITE + "(?:" + BOND + SITE + ")*" +
  "|" + SUPPORT.source +
  "|[A-Z][a-z]?\\([0-9]{3}\\)" +
  "|" + COMPONENT + "(?:(?:" + BOND + "|/|·[0-9]*)" + COMPONENT + ")*(?:[⁰¹²³⁴⁵⁶⁷⁸⁹]*[⁺⁻+−-](?![+−-])|[*•])?" +
  ")(?![a-zA-Z0-9])", "gu");
const x = (item: PdfTextItemLike): number => Number(item.transform[4]);
const y = (item: PdfTextItemLike): number => Number(item.transform[5]);

function isFormula(text: string): boolean {
  if (ARROW.test(text)) return /[+0-9₀-₉*•]/u.test(text);
  const support = SUPPORT.exec(text);
  if (support?.[0] === text) return ELEMENTS.has(support[1]);
  const atoms = text.match(/[A-Z][a-z]?/gu);
  if (!atoms?.every(atom => ELEMENTS.has(atom))) return false;
  // A section, model name or variable like B2 is weak evidence. Require a
  // compound, a common elemental molecule, or explicit chemical notation.
  return /[₀-₉η*•⁺⁻(]/u.test(text) || /^(?:H2|N2|O[23]|F2|Cl2|Br2|I2|S8)$/u.test(text)
    || (atoms.length > 1 && /[0-9‐‑–—−≡-]/u.test(text))
    || (/[+−-]$/u.test(text) && (atoms.length > 1 || atoms[0].length === 2 || /^(?:H|K|F|I)[+−-]$/u.test(text)));
}

function isReactionDisplay(text: string): boolean {
  if (!ARROW.test(text) || !/[A-Z]/u.test(text) || !/[+0-9₀-₉*•þ]/u.test(text)) return false;
  const body = text.replaceAll("(aq)", "");
  return !/[a-z]{2,}/u.test(body) && /^[A-Za-z0-9₀-₉α-ω⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻→⇌⇄↔⟶⟷−‐‑–—•·*+().:=[\]ðÞþ-]+$/u.test(body);
}

interface Run {
  item: PdfTextItemLike;
  start: number;
  end: number;
}

export function splitPdfChemistry(items: readonly PdfTextItemLike[], measure?: PdfTextMeasure) {
  const output: PdfTextItemLike[] = [];
  const formulas = new Map<PdfTextItemLike, Omit<PdfFormula, "placeholder">>();
  const emit = (parts: PdfTextItemLike[], text: string, display: boolean): void => {
    const main = parts.reduce((a, b) => size(a) >= size(b) ? a : b);
    const fontSize = size(main), baselineY = y(main);
    const padding = fontSize * (display ? 0.12 : 0.025);
    const left = Math.min(...parts.map(x)) - padding;
    const right = Math.max(...parts.map(item => x(item) + (item.width ?? 0))) + padding;
    let bottom = baselineY - fontSize * 0.3 - padding, top = baselineY + fontSize * 0.82 + padding;
    for (const item of parts) {
      for (const box of item.glyphs ?? [{ y: y(item), height: size(item) }]) {
        bottom = Math.min(bottom, box.y - box.height * 0.22 - padding);
        top = Math.max(top, box.y + box.height * 0.82 + padding);
      }
    }
    const item = { ...main, str: text, glyphs: undefined, width: right - left,
      transform: [1, 0, 0, fontSize, left, baselineY], preserveOriginal: true };
    formulas.set(item, { text, display, x: left, y: bottom, width: right - left, height: top - bottom, fontSize, baselineY });
    output.push(item);
  };

  let row: PdfTextItemLike[] = [];
  let main: PdfTextItemLike | undefined;
  let right = -Infinity;
  const flush = (): void => {
    const line = row;
    row = [];
    main = undefined;
    right = -Infinity;
    if (!line.length) return;
    const compact = line.map(item => item.str).join("").replace(/\s/gu, "");
    // Symbol fonts can decode parentheses as ð Þ and equality as ¼. Preserve
    // the complete reaction (including radical bullets) before list detection.
    if (isReactionDisplay(compact) || (compact.includes("¼") && /ð\d+Þ$/u.test(compact))) {
      emit(line.filter(item => item.str.trim()), compact, true);
      return;
    }
    let text = "";
    const runs: Run[] = [];
    let previous: PdfTextItemLike | undefined;
    for (const item of line) {
      if (previous && x(item) - x(previous) - (previous.width ?? 0) > Math.max(size(item), size(previous)) * 0.14
        && !/\s$/u.test(text)) text += " ";
      const start = text.length;
      text += item.str;
      runs.push({ item, start, end: text.length });
      if (item.str.trim()) previous = item;
    }
    const range = (start: number, end: number): PdfTextItemLike[] => runs.flatMap(run => {
      if (start === end || run.end <= start || run.start >= end) return [];
      return [sliceTextItem(run.item, Math.max(0, start - run.start), Math.min(run.end, end) - run.start, measure)];
    });
    const matches = [...text.matchAll(FORMULA)].filter(match => isFormula(match[0]));
    // Energies and similar quantities have word-like subscripts. Accept them
    // only when all the letters after the base really are lowered glyphs.
    for (const match of text.matchAll(/(?<![a-zA-Z])(Δ?[A-Z])([a-zA-Z]+(?:\/[a-zA-Z]+)?)(?:\([a-z]{2,8}\))?(?![a-zA-Z0-9]|\s*[bN<>≤≥]\s*\d)/gu)) {
      const start = match.index + match[1].length;
      const run = runs.find(r => start >= r.start && start < r.end);
      if (!run?.item.glyphs || (start > run.start && !run.item.glyphs.some(g => g.height < size(run.item) * 0.85))) continue;
      const base = range(start - 1, start)[0];
      const sub = range(start, start + match[2].length);
      if (base && sub.length && sub.every(part => part.glyphs?.length
        && part.glyphs.every(g => g.height < size(base) * 0.85 && g.y < y(base) - size(base) * 0.1))) matches.push(match);
    }
    if (!matches.length) {
      output.push(...line);
      return;
    }
    matches.sort((a, b) => a.index - b.index);
    let cursor = 0;
    for (const match of matches) {
      if (match.index < cursor) continue;
      const before = range(cursor, match.index);
      const next = range(match.index, match.index + match[0].length);
      const visible = before.filter(item => item.str.trim());
      const separator = visible[0];
      // In catalyst rankings the comparison sign may decode as a Latin
      // letter. Only isolate a distinct-font glyph between two formulas.
      if (cursor && visible.length === 1 && /^[a-zA-Z<>≤≥]$/u.test(separator.str.trim())
        && separator.fontFace && separator.fontFace !== output.at(-1)?.fontFace && separator.fontFace !== next[0].fontFace) {
        emit(visible, separator.str.trim(), false);
      } else output.push(...before);
      cursor = match.index + match[0].length;
      emit(next, match[0], false);
    }
    output.push(...range(cursor, text.length));
  };
  for (const item of items) {
    if (item.preserveOriginal || item.tocPart) {
      flush();
      output.push(item);
      continue;
    }
    if (item.str.trim()) {
      if (main) {
        const em = Math.max(size(item), size(main));
        const gap = x(item) - right;
        const label = /^[ð(]\d*[Þ)]?$/u.test(item.str.trim()) && row.some(run => ARROW.test(run.str) || run.str.includes("¼"));
        // Brackets can be painted after the entire subscript they enclose.
        // Compare against the row baseline and furthest advance, not the
        // previous bracket's baseline and width.
        if (item.tableCell !== main.tableCell || Math.abs(y(item) - y(main)) > em * 0.85
          || (gap < -em * 4 && item.str !== "ð") || (gap > em * 1.4 && !label)) flush();
      }
      if (!main || size(item) > size(main)) main = item;
      right = Math.max(right, x(item) + (item.width ?? 0));
    }
    row.push(item);
  }
  flush();
  return { items: output, formulas };
}
