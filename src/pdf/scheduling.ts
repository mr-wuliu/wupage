interface PageBounds {
  top: number;
  bottom: number;
}

export function selectPdfTranslationPages<T extends { pageNumber: number }>(pages: readonly T[], readingPage: number, radius: number | null): T[] {
  return pages.filter((page) => radius === null || Math.abs(page.pageNumber - readingPage) <= radius);
}

// Page rows are ordered vertically. Locate the row at the reading position in
// logarithmic time, even in manuals containing thousands of pages.
export function findReadingPage<T>(pages: readonly T[], getBounds: (page: T) => PageBounds, readingY: number): T | undefined {
  let low = 0;
  let high = pages.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (getBounds(pages[middle]).bottom < readingY) low = middle + 1;
    else high = middle;
  }
  return pages[low];
}

export function takeNearestPage<T extends { pageNumber: number }>(pending: Set<T>, readingPage: number): T | undefined {
  let next: T | undefined;
  for (const page of pending) {
    if (!next || Math.abs(page.pageNumber - readingPage) < Math.abs(next.pageNumber - readingPage)) next = page;
  }
  if (next) pending.delete(next);
  return next;
}

/** Give the reading page the full frame budget. Export renders its pages directly. */
export function createPreviewQueue<T extends { pageNumber: number }>(
  readingPage: () => number, render: (page: T) => Promise<void>, release: (page: T) => void
) {
  const pending = new Set<T>();
  const leaving = new Set<T>();
  let active: T | undefined;
  let frame: number | undefined;
  let resume: ReturnType<typeof setTimeout> | undefined;
  let lastOffset = 0, lastTime = -Infinity;
  function settle() {
    resume = undefined;
    for (const page of leaving) release(page);
    leaving.clear();
    schedule();
  }
  function schedule() {
    if (active || resume !== undefined || frame !== undefined || !pending.size) return;
    frame = requestAnimationFrame(async () => {
      frame = undefined;
      if (resume !== undefined) return;
      const next = takeNearestPage(pending, pending.size > 1 ? readingPage() : 0);
      if (!next) return;
      active = next;
      try {
        await render(next);
      } finally {
        if (active === next) {
          active = undefined;
          schedule();
        }
      }
    });
  }
  return {
    get moving() { return resume !== undefined; },
    add(page: T) { leaving.delete(page); pending.add(page); schedule(); },
    remove(page: T) {
      pending.delete(page);
      // Removing a selection layer may detach thousands of nodes. A quick
      // reversal can reuse the mounted page without rebuilding that subtree.
      if (resume !== undefined) leaving.add(page);
      else release(page);
    },
    // Use actual viewport motion for both wheel scrolling and scrollbar
    // dragging. Keep mounted pages visible and discard skipped work via remove().
    scroll(offset: number, height: number, now: number) {
      const distance = Math.abs(offset - lastOffset);
      const elapsed = Math.max(8, now - lastTime);
      lastOffset = offset;
      lastTime = now;
      // A jump or a speed above three screens per second. A slow tail
      // should let previewing resume even if scroll events continue.
      if (distance < height / 2 && distance < height * 3 * elapsed / 1000) return;
      clearTimeout(resume);
      resume = setTimeout(settle, 150);
    },
    clear() {
      pending.clear();
      leaving.clear();
      active = undefined;
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      clearTimeout(resume);
      resume = undefined;
      lastOffset = 0;
      lastTime = -Infinity;
    }
  };
}
