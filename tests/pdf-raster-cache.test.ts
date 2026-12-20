import { describe, expect, it } from "vitest";
import { PdfRasterCache } from "../src/pdf/raster-cache";

function rasterPage(width = 1024, height = 1024, operatorCount = 30_000) {
  const surface = () => ({ width, height, getContext: () => ({ isContextLost: () => false }) });
  return { canvas: surface(), translatedBaseCanvas: surface(), renderViewport: { scale: 1, width, height },
    operatorCount } as unknown as Parameters<PdfRasterCache["take"]>[0];
}

describe("PDF vector page raster cache", () => {
  it("keeps original canvases in place and hands ownership back on a cache hit", () => {
    const cache = new PdfRasterCache();
    const page = rasterPage();
    cache.release(page, true);
    expect(cache.take(page)).toBe(true);
    expect(cache.take(page)).toBe(false);
    cache.clear();
    expect(page.canvas.width).toBe(1024);
    expect(page.translatedBaseCanvas.height).toBe(1024);
  });

  it("rejects mismatched scale, size or lost drawing context", () => {
    const cache = new PdfRasterCache();
    const page = rasterPage();
    cache.release(page, true);
    page.renderViewport!.scale = 1.01;
    expect(cache.take(page)).toBe(false);
    cache.release(page, true);
    page.translatedBaseCanvas.height++;
    expect(cache.take(page)).toBe(false);
    page.translatedBaseCanvas.height--;
    cache.release(page, true);
    page.canvas.getContext = (() => ({ isContextLost: () => true })) as unknown as HTMLCanvasElement["getContext"];
    expect(cache.take(page)).toBe(false);
  });

  it("frees ordinary pages, oversized pages and interrupted renders immediately", () => {
    const cache = new PdfRasterCache();
    const interrupted = rasterPage();
    for (const page of [rasterPage(800, 1000, 4000), rasterPage(4096, 4096), interrupted]) {
      cache.release(page, page !== interrupted);
      expect(page.canvas.width).toBe(0);
      expect(page.translatedBaseCanvas.height).toBe(0);
      expect(cache.take(page)).toBe(false);
    }
  });

  it("evicts the oldest offscreen pair at the byte limit and clears on document replacement", () => {
    const cache = new PdfRasterCache();
    const pages = Array.from({ length: 6 }, () => rasterPage()); // Each pair is 8 MiB.
    for (const page of pages.slice(0, 5)) cache.release(page, true);
    expect(cache.take(pages[0])).toBe(true);
    cache.release(pages[0], true);
    cache.release(pages[5], true);
    expect(cache.take(pages[1])).toBe(false);
    expect(pages[1].canvas.width).toBe(0);
    expect(cache.take(pages[0])).toBe(true);
    cache.clear();
    expect(pages[0].canvas.width).toBe(1024);
    expect(pages[5].canvas.width).toBe(0);
    expect(cache.take(pages[5])).toBe(false);
  });
});
