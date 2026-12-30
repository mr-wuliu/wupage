import { describe, expect, it, vi } from "vitest";
import { createPreviewQueue, findReadingPage, selectPdfTranslationPages, takeNearestPage } from "../src/pdf/scheduling";

describe("PDF translation scheduling", () => {
  const pages = Array.from({ length: 1367 }, (_, index) => ({ pageNumber: index + 1 }));

  it("skips intermediate pages in a fast scroll and keeps slow scrolling responsive", async () => {
    vi.useFakeTimers();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    try {
      const render = vi.fn();
      const release = vi.fn();
      const queue = createPreviewQueue(() => 10, render, release);
      queue.add(pages[1]);
      queue.scroll(800, 1000, 100);
      frames.shift()!(100);
      expect(render).not.toHaveBeenCalled();
      queue.remove(pages[1]);
      queue.remove(pages[9]);
      queue.add(pages[9]);
      vi.advanceTimersByTime(80);
      queue.scroll(1200, 1000, 180);
      vi.advanceTimersByTime(80);
      expect(frames).toHaveLength(0);
      expect(queue.moving).toBe(true);
      expect(release).not.toHaveBeenCalled();
      vi.advanceTimersByTime(80);
      expect(queue.moving).toBe(false);
      expect(release).toHaveBeenCalledExactlyOnceWith(pages[1]);
      await frames.shift()!(300);
      expect(render).toHaveBeenCalledExactlyOnceWith(pages[9]);
      queue.scroll(1220, 1000, 310);
      queue.add(pages[10]);
      await frames.shift()!(320);
      expect(render).toHaveBeenLastCalledWith(pages[10]);
      queue.scroll(5000, 1000, 340);
      queue.add(pages[14]);
      queue.remove(pages[10]);
      queue.clear();
      vi.runAllTimers();
      expect(release).toHaveBeenCalledOnce();
      expect(frames).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("finishes the current preview before starting another and drops obsolete pages and documents", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0, reading = 3;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
    const step = () => {
      expect(frames.size).toBe(1);
      const [key, callback] = [...frames][0];
      frames.delete(key);
      return callback(0);
    };
    try {
      const rendered: number[] = [];
      const release = vi.fn();
      const queue = createPreviewQueue(() => reading, async page => { rendered.push(page.pageNumber); }, release);
      pages.slice(0, 4).forEach(queue.add);
      queue.add(pages[2]);
      const first = step();
      expect(rendered).toEqual([3]);
      expect(frames.size).toBe(0);
      reading = 1;
      queue.remove(pages[0]);
      expect(release).toHaveBeenCalledExactlyOnceWith(pages[0]);
      await first;
      const second = step();
      expect(rendered).toEqual([3, 2]);
      queue.clear();
      await second;
      expect(frames.size).toBe(0);
      queue.add(pages[5]);
      await step();
      expect(rendered).toEqual([3, 2, 6]);
      expect(frames.size).toBe(0);
    } finally { vi.unstubAllGlobals(); }
  });

  it("selects only the current page and five pages on either side, bounded by document edges", () => {
    expect(selectPdfTranslationPages(pages, 800, 5).map((page) => page.pageNumber))
      .toEqual(Array.from({ length: 11 }, (_, index) => 795 + index));
    expect(selectPdfTranslationPages(pages, 1, 5)).toHaveLength(6);
    expect(selectPdfTranslationPages(pages, 1367, 5)).toHaveLength(6);
    expect(selectPdfTranslationPages(pages, 800, 0)).toEqual([pages[799]]);
    expect(selectPdfTranslationPages(pages, 800, null)).toHaveLength(1367);
  });

  it("locates the page being read in a long document with few layout reads", () => {
    let reads = 0;
    const result = findReadingPage(pages, (page) => {
      reads++;
      return { top: (page.pageNumber - 800) * 1000, bottom: (page.pageNumber - 800) * 1000 + 982 };
    }, 300);
    expect(result?.pageNumber).toBe(800);
    expect(reads).toBeLessThan(12);
  });

  it("prioritizes the current page and adjusts pending work after a scroll", () => {
    const pending = new Set(pages);
    expect(takeNearestPage(pending, 800)?.pageNumber).toBe(800);
    expect(takeNearestPage(pending, 800)?.pageNumber).toBe(799);
    expect(takeNearestPage(pending, 1200)?.pageNumber).toBe(1200);
    expect(takeNearestPage(pending, 1200)?.pageNumber).toBe(1199);
    expect(pending.size).toBe(1363);
  });

  it("finishes all remaining pages once, including pages before the reading position", () => {
    const pending = new Set(pages.slice(0, 5));
    const completed = [];
    while (pending.size) completed.push(takeNearestPage(pending, 4)?.pageNumber);
    expect(completed).toEqual([4, 3, 5, 2, 1]);
    expect(takeNearestPage(pending, 4)).toBeUndefined();
    expect(findReadingPage([], () => ({ top: 0, bottom: 0 }), 200)).toBeUndefined();
  });
});
