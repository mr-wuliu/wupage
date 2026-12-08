import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pins from "./runtime.json";

export async function verifyBergamotRuntime(root: string): Promise<string> {
  const runtime = resolve(root, "vendor/bergamot");
  const recipe = resolve(root, "build/bergamot");
  const manifest = JSON.parse(await readFile(resolve(runtime, "manifest.json"), "utf8")) as {
    inputs: Record<string, string>;
    files: Record<string, string>;
  };
  const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  if (pkg.dependencies["@browsermt/bergamot-translator"] !== pins.workerPackageVersion) {
    throw new Error("Bergamot worker version changed. Review the native runtime before bundling.");
  }
  async function check(directory: string, names: string[], hashes: Record<string, string>) {
    for (const name of names) {
      const bytes = await readFile(resolve(directory, name));
      if (createHash("sha256").update(bytes).digest("hex") !== hashes[name]) {
        throw new Error(`Bergamot runtime integrity check failed: ${name}`);
      }
    }
  }
  await check(recipe, ["runtime.json", "build.py", "marian.patch"], manifest.inputs);
  await check(runtime, ["bergamot-translator-worker.js", "bergamot-translator-worker.wasm"], manifest.files);
  return runtime;
}
