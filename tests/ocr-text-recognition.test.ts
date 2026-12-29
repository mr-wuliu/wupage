import { afterEach, describe, expect, it, vi } from "vitest";
import { recognizeImageText } from "../src/background/ocr";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import type { ExtensionSettings } from "../src/shared/types";

const DATA_URL = "data:image/png;base64,aGVsbG8=";
const SETTINGS = structuredClone(DEFAULT_SETTINGS) as ExtensionSettings;

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function stubChrome(sendMessage: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("chrome", {
    offscreen: { hasDocument: async () => true },
    runtime: { sendMessage }
  });
}

describe("background OCR text recognition", () => {
  it("recognizes a pasted image through the offscreen runtime and joins its lines", async () => {
    const sendMessage = vi.fn(async () => ({
      ok: true,
      data: {
        revision: "v1",
        lines: [
          { text: "Hello world", score: 0.99, poly: [[10, 10], [200, 10], [200, 40], [10, 40]] },
          { text: "from an image", score: 0.99, poly: [[10, 44], [210, 44], [210, 74], [10, 74]] }
        ]
      }
    }));
    stubChrome(sendMessage);
    const result = await recognizeImageText(DATA_URL, SETTINGS, 320, 120);
    expect(sendMessage).toHaveBeenCalledWith({ target: "ocr-offscreen", action: "recognize", dataUrl: DATA_URL });
    expect(result).toEqual({ text: "Hello world from an image", lineCount: 2 });
  });

  it("rejects unsupported or oversized payloads before starting the OCR runtime", async () => {
    const sendMessage = vi.fn();
    stubChrome(sendMessage);
    await expect(recognizeImageText("data:text/html;base64,aGVsbG8=", SETTINGS, 320, 120)).rejects.toThrow("图片格式或尺寸不支持");
    await expect(recognizeImageText("not-an-image", SETTINGS, 320, 120)).rejects.toThrow("图片格式或尺寸不支持");
    await expect(recognizeImageText(`data:image/png;base64,${"A".repeat(18_000_000)}`, SETTINGS, 320, 120)).rejects.toThrow("图片格式或尺寸不支持");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("passes through the OCR runtime error when models are missing", async () => {
    const sendMessage = vi.fn(async () => ({ ok: false, error: "请先点击图片翻译旁的扳手安装 OCR 模型。" }));
    stubChrome(sendMessage);
    await expect(recognizeImageText(DATA_URL, SETTINGS, 320, 120)).rejects.toThrow("请先点击图片翻译旁的扳手安装 OCR 模型。");
  });
});
