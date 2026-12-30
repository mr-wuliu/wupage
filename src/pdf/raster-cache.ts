import type { PdfPageState } from "./page-view";

type RasterPage = Pick<PdfPageState, "canvas" | "translatedBaseCanvas" | "renderViewport" | "operatorCount">;

const MIN_OPERATORS = 20_000;
const BYTE_LIMIT = 40 * 1024 * 1024;

function discard({ canvas, translatedBaseCanvas }: RasterPage): void {
  canvas.width = canvas.height = 0;
  translatedBaseCanvas.width = translatedBaseCanvas.height = 0;
}

// Keep expensive, immutable canvas pairs in place while offscreen. Reading
// their pixels back to the CPU would force the browser to finish drawing
// synchronously. A mounted page owns its canvases and cannot be evicted.
export class PdfRasterCache {
  private readonly entries = new Map<RasterPage, { scale: number; bytes: number }>();
  private bytes = 0;

  clear(): void {
    for (const page of this.entries.keys()) discard(page);
    this.entries.clear();
    this.bytes = 0;
  }

  take(page: RasterPage): boolean {
    const entry = this.remove(page);
    const viewport = page.renderViewport;
    if (!entry || !viewport || entry.scale !== viewport.scale) return false;
    return [page.canvas, page.translatedBaseCanvas].every(canvas =>
      canvas.width === Math.floor(viewport.width) && canvas.height === Math.floor(viewport.height)
      && !canvas.getContext("2d")?.isContextLost?.());
  }

  release(page: RasterPage, complete: boolean): void {
    this.remove(page);
    const { canvas, renderViewport, operatorCount } = page;
    const bytes = canvas.width * canvas.height * 8;
    if (!complete || !renderViewport || operatorCount < MIN_OPERATORS || !bytes || bytes > BYTE_LIMIT) {
      discard(page);
      return;
    }
    for (const key of this.entries.keys()) {
      if (this.bytes + bytes <= BYTE_LIMIT) break;
      this.remove(key);
      discard(key);
    }
    this.entries.set(page, { scale: renderViewport.scale, bytes });
    this.bytes += bytes;
  }

  private remove(page: RasterPage) {
    const entry = this.entries.get(page);
    if (entry) {
      this.entries.delete(page);
      this.bytes -= entry.bytes;
    }
    return entry;
  }
}
