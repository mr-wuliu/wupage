import { resolve } from "node:path";
import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { build as bundle, type Plugin } from "esbuild";
import { defineConfig } from "vite";
import manifest from "./public/manifest.json";
import { browserManifest } from "./build/manifest";
import { verifyOcrRuntime } from "./build/ocr/verify";
import { verifyBergamotRuntime } from "./build/bergamot/verify";

// Match Vite's raw CSS imports in the separately bundled content scripts.
const rawStyles: Plugin = {
  name: "raw-styles",
  setup(build) {
    build.onResolve({ filter: /\.css\?raw$/ }, ({ path, resolveDir }) => ({
      path: resolve(resolveDir, path.slice(0, -"?raw".length)), namespace: "raw-styles"
    }));
    build.onLoad({ filter: /\.css$/, namespace: "raw-styles" }, async ({ path }) => ({
      contents: await readFile(path, "utf8"), loader: "text", watchFiles: [path]
    }));
  }
};

export default defineConfig(({ mode }) => {
  const firefox = mode === "firefox";
  const videoPreview = mode === "video-preview";
  const outDir = videoPreview ? "dist-video-preview" : firefox ? "dist-firefox" : "dist";
  const target = firefox ? "firefox154" : "chrome120";
  const sourcemap = process.env.WUPAGE_SOURCEMAP === "1";
  return {
    test: {
      dir: "tests",
      setupFiles: ["./tests/helpers/browser-i18n.ts"],
      maxWorkers: 2,
      css: { include: [/\.css\?raw$/] }
    },
    plugins: [{
      name: "bundle-local-ocr-runtime",
      apply: "build",
      async closeBundle() {
        const [runtime, bergamot] = await Promise.all([verifyOcrRuntime(__dirname), verifyBergamotRuntime(__dirname)]);
        // Manifest content scripts are classic scripts. Bundle them independently
        // so shared helpers cannot introduce Rollup's module imports into content.js.
        const generated = browserManifest(manifest, firefox);
        const extensionManifest = videoPreview ? { ...generated,
          name: "WuPage 视频字幕预览版", version_name: `${manifest.version}-video-preview.9`,
          action: { ...manifest.action, default_title: "WuPage 视频字幕预览版" }
        } : generated;
        await writeFile(resolve(__dirname, outDir, "manifest.json"), JSON.stringify(extensionManifest, null, 2) + "\n");
        // Manifest styles stay outside the page's CSSOM. Shadow roots use the same two sources.
        const translationStyles = await Promise.all(["src/content/translation.css", "src/shared/translation-emphasis.css"]
          .map(file => readFile(resolve(__dirname, file), "utf8")));
        await writeFile(resolve(__dirname, outDir, "translation.css"), translationStyles.join("\n"));
        for (const file of ["LICENSE", "NOTICE"]) {
          await copyFile(resolve(__dirname, file), resolve(__dirname, outDir, file));
        }
        // Manifest scripts share one copy of RE2 in their isolated world. Some
        // browsers give imported content modules a separate global object.
        const engineFile = "region-regex.js";
        await bundle({ stdin: { contents: 'globalThis.__wupageRegionRegex ??= () => require("re2js").RE2JS;', resolveDir: __dirname },
          outfile: resolve(__dirname, outDir, engineFile), bundle: true, minify: true, sourcemap, format: "iife", platform: "browser", target });
        const sharedRegex = (module: boolean): Plugin => ({
          name: "shared-content-regex",
          setup(build) {
            build.onResolve({ filter: /^\.\/region-regex$/ }, () => ({ path: "region-regex", namespace: "content-regex" }));
            build.onLoad({ filter: /.*/, namespace: "content-regex" }, () => ({
              contents: (module ? `if (!globalThis.__wupageRegionRegex) await import("./${engineFile}");\n` : "")
                + "export const regionRegexEngine = () => globalThis.__wupageRegionRegex();"
            }));
            build.onResolve({ filter: /^\.\/region-regex\.js$/, namespace: "content-regex" }, args => ({ path: args.path, external: true }));
          }
        });
        await bundle({ entryPoints: ["src/content/index.ts"], outfile: resolve(__dirname, outDir, "content.js"),
          bundle: true, minify: true, sourcemap, format: "iife", platform: "browser", target, plugins: [rawStyles, sharedRegex(false)] });
        await bundle({ entryPoints: ["src/content/frame-bootstrap.ts"], outfile: resolve(__dirname, outDir, "frame-bootstrap.js"),
          bundle: true, minify: true, sourcemap, format: "iife", platform: "browser", target, plugins: [sharedRegex(false)] });
        await bundle({ entryPoints: ["src/content/frame-content.ts"], outfile: resolve(__dirname, outDir, "frame-content.js"),
          bundle: true, minify: true, sourcemap, format: "esm", platform: "browser", target, plugins: [rawStyles, sharedRegex(true)] });
        await bundle({ entryPoints: ["src/video/page-bridge.ts"], outfile: resolve(__dirname, outDir, "video-page-bridge.js"),
          bundle: true, minify: true, sourcemap, format: "iife", platform: "browser", target });
        await bundle({ entryPoints: ["src/content/video-subtitles.ts"], outfile: resolve(__dirname, outDir, "video-content.js"),
          bundle: true, minify: true, sourcemap, format: "esm", platform: "browser", target, plugins: [sharedRegex(true)] });
        const output = resolve(__dirname, outDir, "ocr-runtime");
        await mkdir(output, { recursive: true });
        await bundle({ entryPoints: ["src/ocr/sandbox.ts"], outfile: resolve(output, "engine.js"), bundle: true, minify: true, format: "iife", platform: "browser", target, external: ["fs", "path"],
          conditions: ["onnxruntime-web-use-extern-wasm"],
          plugins: [{ name: "ocr-ort-adapter", setup(build) {
            build.onResolve({ filter: /^onnxruntime-web$/ }, () => ({ path: resolve(__dirname, "src/ocr/ort-runtime.ts") }));
            build.onResolve({ filter: /^@techstark\/opencv-js$/ }, () => ({ path: resolve(runtime, "opencv.js") }));
          } }], define: { "process.env.NODE_ENV": '"production"' } });
        for (const file of ["opencv.wasm", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm",
          "opencv-LICENSE.txt", "opencv-NOTICES.txt", "onnxruntime-LICENSE.txt", "onnxruntime-NOTICES.txt"]) {
          await copyFile(resolve(runtime, file), resolve(output, file));
        }
        const bergamotOutput = resolve(__dirname, outDir, "bergamot-runtime");
        await mkdir(bergamotOutput, { recursive: true });
        for (const file of ["translator-worker.js", "bergamot-translator-worker.js", "bergamot-translator-worker.wasm"]) {
          const source = file === "translator-worker.js"
            ? resolve(__dirname, "node_modules/@browsermt/bergamot-translator/worker", file)
            : resolve(bergamot, file);
          if (firefox && file === "translator-worker.js") {
            const contents = await readFile(source, "utf8");
            const fetchWasm = "const response = await self.fetch(new URL('./bergamot-translator-worker.wasm', self.location));";
            if (!contents.includes(fetchWasm)) throw new Error("Bergamot worker WASM loading changed; review the Firefox adapter.");
            await writeFile(resolve(bergamotOutput, file), contents.replace(fetchWasm,
              'const response = new Response(this.options.wasmBinary, { headers: { "Content-Type": "application/wasm" } });'));
          } else await copyFile(source, resolve(bergamotOutput, file));
        }
      }
    }],
    build: {
      outDir,
      target,
      emptyOutDir: true,
      sourcemap,
      modulePreload: false,
      rollupOptions: {
        input: {
          background: resolve(__dirname, "src/background/index.ts"),
          popup: resolve(__dirname, "popup.html"),
          vocabulary: resolve(__dirname, "vocabulary.html"),
          options: resolve(__dirname, "options.html"),
          pdf: resolve(__dirname, "pdf.html"),
          ocrOffscreen: resolve(__dirname, "ocr-offscreen.html")
        },
        output: {
          entryFileNames: "[name].js",
          chunkFileNames: "assets/[name]-[hash].js",
          assetFileNames: "assets/[name]-[hash][extname]"
        }
      }
    }
  };
});
