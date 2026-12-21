import { t } from "../shared/i18n";
import { validatePdfMathTranslation } from "./math";
import type { PdfTextBlock } from "./model";
import { preserveReferences } from "./references";
import { normalizeProtectedText } from "../shared/protected-text";

export interface PdfDocumentPage {
  blocks: PdfTextBlock[];
  width: number;
  height: number;
  sourceText: string;
}

export interface PdfDocumentContext {
  context: string;
  abbreviations: Map<string, string>;
}

export function preparePdfDocument(pages: PdfDocumentPage[], name: string): PdfDocumentContext {
  preserveReferences(pages);
  const headers = new Map<string, number>();
  for (const page of pages) for (const text of new Set(page.blocks.filter((block) => isMarginBlock(block, page.height)).map((block) => block.text))) {
    headers.set(text, (headers.get(text) ?? 0) + 1);
  }
  // Bibliographies can define unrelated abbreviations. Keep those out of the
  // glossary as well as the paragraphs sent for translation.
  const source = pages.map(page => page.blocks.some(block => block.role === "reference")
    ? page.blocks.filter(block => block.role !== "reference" && !block.backgroundText).map(sourceBlockText).join(" ")
    : page.sourceText).join("\n");
  // An adsorbed species (CO*) may be referred to without the star in prose
  // or a table. Keep its plain spelling as searchable text. Requiring the
  // marked form avoids treating ordinary words like NO as chemistry globally.
  const chemicalSymbols = new Set<string>();
  for (const page of pages) for (const block of page.blocks) {
    if (block.role === "reference") continue;
    for (const formula of block.formulas ?? []) {
      const species = /^([A-Z]{2,11}|H|O)\*$/u.exec(formula.text);
      if (species) chemicalSymbols.add(species[1]);
    }
  }
  const abbreviations = new Map<string, string>();
  for (const match of source.matchAll(/\b([A-Z][A-Z\d-]{1,11})\s*[=＝]\s*([\p{L}][^.;\n=]{3,100})/gu)) {
    const expansion = match[2].trim();
    if (expansion.split(/\s+/u).length >= 2) abbreviations.set(match[1], expansion);
  }
  // Parenthesised abbreviations are common in abstracts. Limit the expansion
  // to the acronym's initial letters rather than collecting a whole sentence.
  for (const match of source.matchAll(/([A-Za-z][A-Za-z -]{5,90})\s*\(([A-Z]{2,8})\)/gu)) {
    const words = match[1].trim().split(/\s+/u);
    const tail = words.slice(-match[2].length).join(" ");
    if (tail.split(/[ -]+/u).map((word) => word[0]).join("").toUpperCase() === match[2]) {
      if (!abbreviations.has(match[2])) abbreviations.set(match[2], tail);
    }
  }
  for (const page of pages) {
    const panels = page.blocks.filter((block) => block.fontWeight >= 600 && block.text.length < 100
      && /^[A-Z]\s+\p{L}/u.test(block.text) && block.lines.length <= 2);
    const panelLetters = new Set(panels.map((block) => block.text[0]));
    for (const block of page.blocks) {
      if (!block.translatable || block.role === "reference") continue;
      if (chemicalSymbols.size) block.chemicalSymbols = chemicalSymbols;
      if ((isMarginBlock(block, page.height) && (headers.get(block.text) ?? 0) >= Math.max(2, Math.ceil(pages.length / 2)))
        || abbreviations.has(block.text.trim()) || chemicalSymbols.has(block.text.trim()) || /^(?:https?:\/\/|www\.)\S+$/iu.test(block.text.trim())
        || /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(block.text.trim())) {
        block.translatable = false;
        block.preserveOriginal = true;
        block.role = "identifier";
      } else if (panelLetters.size >= 2 && panels.includes(block)) block.role = "figure-label";
    }
  }
  const firstPage = pages[0];
  const title = firstPage?.blocks.filter((block) => block.translatable && block.text.length > 20)
    .sort((a, b) => b.fontSize - a.fontSize)[0];
  const abstractIndex = firstPage?.blocks.findIndex(block => /^(?:abstract\b|摘要)/iu.test(block.text.trim())) ?? -1;
  const overviewBlocks = abstractIndex >= 0 ? firstPage!.blocks.slice(abstractIndex, abstractIndex + 3)
    : firstPage?.blocks.filter(block => block.translatable && block.lines.length >= 3).slice(0, 4) ?? [];
  const abstract = overviewBlocks.filter(block => block.translatable).map(sourceBlockText).join(" ").slice(0, 2200);
  const glossary = [...abbreviations].slice(0, 60).map(([term, expansion]) => `${term} = ${expansion}`).join("\n");
  return { abbreviations, context: [
    `Academic document: ${(title ? sourceBlockText(title) : name).slice(0, 300)}`,
    abstract && `Document overview (source material): ${abstract}`,
    glossary && `Abbreviations defined by this document (preserve identifiers and use these meanings):\n${glossary}`,
    "Translate prose only. Preserve statistical values, identifiers, citation markers and figure panel letters. Use consistent technical terminology."
  ].filter(Boolean).join("\n") };
}

function sourceBlockText(block: PdfTextBlock): string {
  return block.text.replace(/⟪WUPAGE\d+⟫/gu, (marker) => block.formulas?.find((formula) => formula.placeholder === marker)?.text ?? "");
}

export function pdfPageTranslationContext(document: PdfDocumentContext, blocks: PdfTextBlock[], adjacent: PdfTextBlock[] = []): string {
  const passage = blocks.filter((block) => block.translatable && block.text.length >= 60).map(sourceBlockText).join("\n").slice(0, 6000);
  const neighbours = adjacent.filter(block => block.translatable && block.text.length >= 20).map(sourceBlockText).join("\n").slice(0, 2400);
  return [document.context, passage && `Source passages on this page (reference only, including neighbouring sentence fragments):\n${passage}`,
    neighbours && `Adjacent page passages (context only; translate only the requested texts):\n${neighbours}`].filter(Boolean).join("\n");
}

function isMarginBlock(block: PdfTextBlock, height: number): boolean {
  const y = block.lines[0]?.baselineY;
  return block.text.length < 300 && (y < height * 0.06 || y > height * 0.9);
}

// Format 0 is the original bold prefix. Link labels get their own protected
// pairs, so a translator may reorder them without receiving the link targets.
function formattedSource(block: PdfTextBlock): string {
  const boldEnd = block.boldPrefix && block.text.startsWith(block.boldPrefix) ? block.boldPrefix.length : 0;
  const section = (start: number, end: number) => {
    let text = "", cursor = start;
    block.links?.forEach((span, i) => {
      if (span.start < start || span.end > end || span.end <= span.start) return;
      text += block.text.slice(cursor, span.start) + `⟪WUPAGEOPEN${i + 1}⟫`
        + block.text.slice(span.start, span.end) + `⟪WUPAGECLOSE${i + 1}⟫`;
      cursor = span.end;
    });
    return text + block.text.slice(cursor, end);
  };
  return (boldEnd ? `⟪WUPAGEOPEN0⟫${section(0, boldEnd)}⟪WUPAGECLOSE0⟫` : "") + section(boldEnd, block.text.length);
}

export function preparePdfTranslation(block: PdfTextBlock, abbreviations: ReadonlyMap<string, string>): {
  text: string;
  restore: (translation: string) => string;
} {
  const literals: Array<{ placeholder: string; text: string }> = [];
  let serial = Math.max(-1, ...(block.text.match(/⟪WUPAGE\d+⟫/gu) ?? []).map((marker) => Number(/\d+/u.exec(marker)![0]))) + 1;
  const protect = (text: string): string => {
    const placeholder = `⟪WUPAGE${serial++}⟫`;
    literals.push({ placeholder, text });
    return placeholder;
  };
  const source = formattedSource(block);
  let text = source.split(/(⟪WUPAGE(?:OPEN|CLOSE)?\d+⟫)/gu).map((part) => {
    if (/^⟪WUPAGE(?:OPEN|CLOSE)?\d+⟫$/u.test(part)) return part;
    return part.replace(/\[\d+(?:\s*[,;–−-]\s*\d+)*\]|https?:\/\/[^\s]+|\b[A-Z][A-Z\d-]{0,11}\b|(?<![\p{L}\p{N}])\d+(?:[·.,]\d+)*(?:\s*[–−-]\s*\d+(?:[·.,]\d+)*)?(?:%|‰)?(?!\p{L})/gu,
      (value) => /^\[\d/u.test(value) || /^https?:/u.test(value) || abbreviations.has(value) || block.chemicalSymbols?.has(value)
        || (/^\d/u.test(value) && (abbreviations.size > 0 || /[·.,%‰–−-]/u.test(value))) ? protect(value) : value);
  }).join("");
  if (block.role === "figure-label") text = text.replace(/^([A-Z])(?=\s)/u, protect);
  return { text, restore: (translation) => {
    if (block.boldPrefix || block.links?.length) {
      const normalized = normalizeProtectedText(text, translation);
      if (normalized === undefined) throw new Error(t("theServiceDidNotPreserveTextFormattingRetry"));
      translation = normalized;
    }
    validatePdfMathTranslation(translation, [...(block.formulas ?? []), ...literals]);
    for (const literal of literals) translation = translation.replace(literal.placeholder, literal.text);
    return translation;
  } };
}
