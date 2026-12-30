import { t } from "../shared/i18n";

interface FitCandidate {
  block: HTMLElement;
  text: HTMLElement;
  size: number;
  inset: number;
  fits: boolean;
}

function createProbe(block: HTMLElement, text: HTMLElement, size?: number): HTMLElement {
  const probe = text.cloneNode(true) as HTMLElement;
  Object.assign(probe.style, { position: "absolute", left: "0px", top: "0px", visibility: "hidden", pointerEvents: "none",
    width: block.style.width, height: block.style.height });
  if (size !== undefined) {
    scaleTranslationText(probe, size);
    probe.style.paddingTop = "0px";
  }
  block.append(probe);
  return probe;
}

function overflows(text: HTMLElement): boolean {
  return text.scrollHeight > text.clientHeight + 1 || text.scrollWidth > text.clientWidth + 1;
}

// Read all candidates at the same font-search step together. Alternating a
// DOM write and a layout read for every block forces a full layout per probe.
function measureCandidates(candidates: FitCandidate[]): void {
  if (!candidates.length) return;
  const range = document.createRange();
  const probes = candidates.map(({ block, text, size }) => createProbe(block, text, size));
  try {
    candidates.forEach((candidate, index) => {
      let probe = probes[index];
      if (!probe.clientWidth || !probe.clientHeight) {
        // Fall back to the live text only if the browser cannot measure a clone.
        probe = candidate.text;
        scaleTranslationText(probe, candidate.size);
        probe.style.paddingTop = "0px";
      }
      const bounds = probe.getBoundingClientRect();
      const scale = bounds.width / probe.clientWidth;
      if (probe === candidate.text && !scale) {
        candidate.fits = true;
        probes[index].remove();
        return;
      }
      range.selectNodeContents(probe);
      const content = range.getBoundingClientRect();
      const inset = scale ? Math.max(0, (bounds.top - content.top) / scale) : 0;
      // Empty ranges at the viewport origin are not a font overhang.
      candidate.inset = content.width > 0 && content.height > 0 && inset <= candidate.size * 2 ? inset : 0;
      if (probe === candidate.text) {
        probe.style.paddingTop = `${candidate.inset}px`;
        candidate.fits = !overflows(probe);
        probes[index].remove();
      }
    });
    // Firefox can retain the preceding editable frame's scroll metrics.
    // A fresh frame also measures the space needed by tall inline formulas.
    candidates.forEach(({ block, inset }, index) => {
      const probe = probes[index];
      if (!inset || !probe.parentNode) return;
      const adjusted = probe.cloneNode(true) as HTMLElement;
      adjusted.style.paddingTop = `${inset}px`;
      probe.remove();
      probes[index] = adjusted;
      block.append(adjusted);
    });
    probes.forEach((probe, index) => {
      if (probe.parentNode) candidates[index].fits = !overflows(probe);
    });
  } finally {
    for (const probe of probes) probe.remove();
  }
}

export function fitTranslationBlock(block: HTMLElement): void {
  fitTranslationBlocks([block]);
}

export interface TranslationFit {
  height: string;
  size: number;
  inset: number;
}

export function applyTranslationFit(block: HTMLElement, fit: TranslationFit): void {
  block.style.height = fit.height;
  const text = block.querySelector<HTMLElement>(".translation-block-text")!;
  scaleTranslationText(text, fit.size);
  text.style.paddingTop = `${fit.inset}px`;
}

export function fitTranslationBlocks(inserted: readonly HTMLElement[]): TranslationFit[] {
  const candidates = inserted.flatMap(block => {
    if (block.dataset.userEdited) return [];
    const text = block.querySelector<HTMLElement>(".translation-block-text");
    if (!text?.clientWidth || !text.clientHeight) return [];
    const size = numericStyle(text.style.fontSize);
    const scale = Number(block.parentElement?.dataset.coordinateScale) || 1;
    const preferred = Number(block.dataset.preferredFontSize) || size;
    const low = Math.max(Math.min(scale, size), Math.min(size, preferred * 0.6));
    return [{ block, text, size, inset: 0, fits: false, scale, low, high: size, initialSize: size }];
  });
  for (const { block } of candidates) setTranslationBlockOverflow(block, false);
  measureCandidates(candidates);
  const grown = candidates.filter(({ block, fits }) =>
    !fits && Number(block.dataset.maximumAutoHeight) > numericStyle(block.style.height));
  // Growth used to run at insertion time. Newly inserted later siblings
  // were not yet present, whereas existing partial translations were.
  const batch = new Set(inserted);
  for (const { block } of grown) growTranslationBlock(block, block.parentElement!, Number(block.dataset.maximumAutoHeight), batch);
  measureCandidates(grown);

  // Find the largest size that fits, including browser-specific font metrics.
  const shrinking = candidates.filter(candidate => !candidate.fits);
  for (const candidate of shrinking) candidate.size = candidate.low;
  measureCandidates(shrinking);
  const searchable = shrinking.filter(candidate => candidate.fits);
  const failed = shrinking.filter(candidate => !candidate.fits);
  for (let attempt = 0; attempt < 12; attempt++) {
    const active = searchable.filter(({ low, high, scale }) => high - low > 0.02 * scale);
    if (!active.length) break;
    for (const candidate of active) candidate.size = (candidate.low + candidate.high) / 2;
    measureCandidates(active);
    for (const candidate of active) {
      if (candidate.fits) candidate.low = candidate.size;
      else candidate.high = candidate.size;
    }
  }
  for (const candidate of searchable) candidate.size = candidate.low;
  // An unreadable minimum must not replace the original when no size fits.
  for (const candidate of failed) candidate.size = candidate.initialSize;
  measureCandidates(shrinking);
  const fits = candidates.map(({ block, size, inset }) => {
    const fit = { height: block.style.height, size, inset };
    applyTranslationFit(block, fit);
    return fit;
  });
  for (const { block } of failed) setTranslationBlockOverflow(block, true);
  return fits;
}

export function refreshTranslationBlockOverflow(block: HTMLElement): boolean {
  return refreshTranslationOverflows([block]).has(block);
}

export function refreshTranslationOverflows(blocks: HTMLElement[]): Set<HTMLElement> {
  const unsafe = new Set<HTMLElement>();
  const visible = blocks.flatMap(block => {
    const text = block.querySelector<HTMLElement>(".translation-block-text");
    if (text?.clientWidth && text.clientHeight) return [{ block, text }];
    if (block.dataset.layoutOverflow) unsafe.add(block);
    return [];
  });
  const probes = visible.map(({ block, text }) => createProbe(block, text));
  try {
    visible.forEach(({ block, text }, index) => {
      const probe = probes[index];
      if (overflows(probe.clientWidth && probe.clientHeight ? probe : text)) unsafe.add(block);
    });
  } finally {
    for (const probe of probes) probe.remove();
  }
  for (const { block } of visible) setTranslationBlockOverflow(block, unsafe.has(block));
  return unsafe;
}

function setTranslationBlockOverflow(block: HTMLElement, overflow: boolean): void {
  const text = block.querySelector<HTMLElement>(".translation-block-text");
  if (overflow) {
    block.dataset.layoutOverflow = "true";
    block.title = t("someTranslatedTextDoesNotFitAtA");
    text?.setAttribute("aria-invalid", "true");
  } else {
    delete block.dataset.layoutOverflow;
    block.removeAttribute("title");
    text?.removeAttribute("aria-invalid");
  }
}

export function setTranslationFontSize(block: HTMLElement, size: number): void {
  const text = block.querySelector<HTMLElement>(".translation-block-text");
  if (text) scaleTranslationText(text, size);
}

function scaleTranslationText(text: HTMLElement, size: number): void {
  const current = numericStyle(text?.style.fontSize ?? "");
  if (!current || !Number.isFinite(size) || size <= 0) return;
  const ratio = size / current;
  text.style.fontSize = `${size}px`;
  text.style.lineHeight = `${numericStyle(text.style.lineHeight) * ratio}px`;
  text.style.paddingTop = `${numericStyle(text.style.paddingTop) * ratio}px`;
  text.style.paddingLeft = `${numericStyle(text.style.paddingLeft) * ratio}px`;
  text.style.textIndent = `${numericStyle(text.style.textIndent) * ratio}px`;
  for (const image of text.querySelectorAll<HTMLElement>(".pdf-inline-formula")) {
    image.style.width = `${numericStyle(image.style.width) * ratio}px`;
    image.style.height = `${numericStyle(image.style.height) * ratio}px`;
    image.style.verticalAlign = `${numericStyle(image.style.verticalAlign) * ratio}px`;
  }
}

export function growTranslationBlock(block: HTMLElement, layer: HTMLElement, maximumHeight?: number, batch?: Set<HTMLElement>): void {
  const text = block.querySelector<HTMLElement>(".translation-block-text");
  if (!text) return;
  const left = numericStyle(block.style.left);
  const right = left + numericStyle(block.style.width);
  const top = numericStyle(block.style.top);
  const height = numericStyle(block.style.height);
  let bottom = numericStyle(layer.style.height) || layer.clientHeight;
  if (maximumHeight !== undefined) bottom = Math.min(bottom, top + maximumHeight);
  for (const other of layer.querySelectorAll<HTMLElement>(".translation-block")) {
    if (other === block) continue;
    if (batch?.has(other) && (block.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const otherLeft = numericStyle(other.style.left);
    const otherTop = numericStyle(other.style.top);
    if (otherTop >= top + height && otherLeft < right && otherLeft + numericStyle(other.style.width) > left) {
      bottom = Math.min(bottom, otherTop - 1);
    }
  }
  block.style.height = `${Math.max(height, Math.min(text.scrollHeight, bottom - top))}px`;
}

export function numericStyle(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
