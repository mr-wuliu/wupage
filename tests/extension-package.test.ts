import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { verifyBergamotRuntime } from "../build/bergamot/verify";

async function manifests(root: string, directory = root): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await manifests(root, path));
    else if (entry.name.toLowerCase() === "manifest.json") result.push(relative(root, path));
  }
  return result.sort();
}

describe("extension package resources", () => {
  it("retains both native and portable integer-matrix interfaces for the pinned translation worker", async () => {
    const runtime = await verifyBergamotRuntime(process.cwd());
    async function matrixInterface(directory: string) {
      const module = await WebAssembly.compile(await readFile(join(directory, "bergamot-translator-worker.wasm")));
      return {
        imports: WebAssembly.Module.imports(module).filter(entry => entry.module === "wasm_gemm").map(entry => entry.name).sort(),
        fallbacks: WebAssembly.Module.exports(module).filter(entry => entry.name.endsWith("Fallback")).map(entry => entry.name).sort()
      };
    }
    const upstream = await matrixInterface("node_modules/@browsermt/bergamot-translator/worker");
    expect(upstream.fallbacks).toHaveLength(7);
    expect(await matrixInterface(runtime)).toEqual(upstream);
  });

  it("ships a single root extension manifest, including public assets", async () => {
    expect(await manifests("public")).toEqual(["manifest.json"]);
  });

  it("keeps PDF font and license bytes consistent with their provenance", async () => {
    const root = "public/pdf-fonts";
    const metadata = JSON.parse(await readFile(join(root, "font-metadata.json"), "utf8")) as {
      files: Record<string, { bytes: number; sha256: string }>;
    };
    for (const [name, expected] of Object.entries(metadata.files)) {
      const bytes = await readFile(join(root, name));
      expect(bytes.byteLength, name).toBe(expected.bytes);
      expect(createHash("sha256").update(bytes).digest("hex"), name).toBe(expected.sha256);
    }
  });

  it("keeps optional PDF font binaries out of the extension package", async () => {
    expect((await readdir("public/pdf-fonts")).sort()).toEqual(["OFL.txt", "font-metadata.json"]);
    const pin = JSON.parse(await readFile("public/pdf-fonts/font-metadata.json", "utf8")).font;
    expect(new URL(pin.source).hostname).toBe("raw.githubusercontent.com");
    expect(pin.source).toContain("/f8d157532fbfaeda587e826d4cd5b21a49186f7c/");
    expect(pin.bytes).toBe(16437364);
    expect(pin.sha256).toBe("2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b");
  });
});
