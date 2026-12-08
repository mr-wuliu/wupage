"""Create an AMO source submission from a committed revision, without local data."""
from __future__ import annotations

import argparse
import io
import json
from pathlib import Path
import subprocess
import zipfile


BUILD_NOTES = """WuPage Translator - Firefox source build

Requirements
- Node.js 22 and npm (the release workflow uses actions/setup-node with Node 22).
- Build with npm on Linux, macOS or Windows. No credentials or paid accounts.

From this archive's root:
  npm ci
  npm run typecheck
  npm test
  npm run build:firefox

The Firefox extension is generated in dist-firefox/. Zip its contents with
manifest.json at the archive root to reproduce the submitted extension.
package-lock.json fixes the exact npm dependency versions.
The extension version is recorded in package.json and public/manifest.json.
The source revision is recorded in SOURCE_REVISION.txt.

Build transformations
- Vite compiles the application; esbuild emits a classic content script and OCR
  sandbox bundle. build/manifest.ts creates the Firefox-specific manifest.
- The custom OpenCV loader and its separate ocr-runtime/opencv.wasm are bundled
  from vendor/ocr/. The custom ONNX Runtime loader and WASM are bundled together.
  All vendored files and their build inputs are verified against manifest.json.
- Source maps are disabled by default. WUPAGE_SOURCEMAP=1 enables them locally.
- The pinned Bergamot worker's WASM loading expression is replaced with a
  Response containing bytes transferred from the extension page. This allows
  cold starts while Firefox is offline. Both browsers use the same native worker.
- The complete PDF export font is optional data, not bundled executable code.
  It is downloaded only after the user chooses installation, verified by size
  and SHA-256, and cached for offline use. Its official Noto source is pinned
  in public/pdf-fonts/font-metadata.json. Without it, export uses page images.
  tests/fixtures/pdf-export-font.otf is a small test-only subset reproduced by
  build/pdf-fonts/build.py; it is not included in extension packages.
- Runtime transformations are in vite.config.ts and run as part of npm builds.

Third-party code
Versions and integrity values are in package-lock.json. Principal libraries:
@browsermt/bergamot-translator 0.4.9 (https://github.com/browsermt/bergamot-translator)
@paddleocr/paddleocr-js 0.4.2 (https://github.com/PaddlePaddle/PaddleOCR)
onnxruntime-web 1.30.0 (https://github.com/microsoft/onnxruntime)
OpenCV 4.10.0 (https://github.com/opencv/opencv)
pdfjs-dist (https://github.com/mozilla/pdf.js)
pdf-lib (https://github.com/Hopding/pdf-lib)
@pdf-lib/fontkit 1.1.1 (https://github.com/Hopding/fontkit)
Noto Sans CJK (SIL OFL; public/pdf-fonts/OFL.txt)
All executable libraries and WASM are bundled. Runtime downloads contain only
OCR/translation model data or PDF font data, verified by size and SHA-256. They are optional
and are initiated by an explicit user action. No remote scripts are executed.

Rebuilding the Bergamot worker (optional for a normal extension build)
- The worker JS API comes from the pinned npm package. Its bundled engine
  identifies itself as v0.4.5+4917c11. build/bergamot/runtime.json pins that
  engine revision and Emscripten 3.1.8. build/bergamot/marian.patch excludes
  training new vocabularies. The worker loads the original model vocabularies.
- With Python 3.11+, Git, Node.js, CMake 3.31.6, Ninja and a C/C++ compiler:
    python3 build/bergamot/build.py --work-dir .npm-cache/bergamot-build --jobs 4
  This regenerates the loader, WASM and hashes in vendor/bergamot/.

Rebuilding the custom OCR libraries (optional for a normal extension build)
- vendor/ocr/ includes precompiled libraries, licenses, notices and SHA-256 pins.
- Exact upstream source commits, compiler and model pins: build/ocr/runtime.json.
- OpenCV interface allowlist: build/ocr/opencv.config.py.
- Full source fetching, model verification and build recipe: build/ocr/build.py.
- On Linux or WSL, with Python 3.11+, Git, make and a C/C++ host compiler:
    python3 -m venv .npm-cache/ocr-venv
    . .npm-cache/ocr-venv/bin/activate
    pip install -r build/ocr/requirements.txt
    python3 build/ocr/build.py --work-dir .npm-cache/ocr-build-native --jobs 4
- This downloads pinned official sources, Emscripten 4.0.23 and model data.
  No credentials are required. Both models retain their original ONNX format.
- OpenCV exports only the core/image-processing interfaces used by PaddleOCR;
  filesystem/preload support and an obsolete demangler flag are removed. Its
  old C++11 override and UMD factory are adapted for Emscripten 4/C++17.
- The OCR build infers tensor types and reduces kernel and schema registrations
  from the two verified graphs. The native session reads ONNX models from memory.
  build/ocr/onnxruntime.patch excludes model editing, offline compilation, plugin
  APIs and ORT-format serialization. build/ocr/model-loading.cmake optimizes
  the model-loading libraries for size. The CPU execution kernels retain -O3.
- ONNX Runtime includes only model-required operators, with SIMD, no pthreads,
  and no contrib, ML or generation operators. The standard threaded filenames
  are retained for compatibility with the npm loader; both files are from the
  same single-thread build. Runtime/model code is not downloaded on execution.

Reviewer testing
1. Install dist-firefox/manifest.json temporarily using about:debugging in
   Firefox 154 or later. Use a new test profile if desired.
2. The default Microsoft browser translation provider needs no account or API key.
   Open an ordinary English web page and use the toolbar popup or floating ball.
3. The settings page offers custom HTTP, OpenAI/Anthropic-compatible and other
   API providers. Credentials are supplied by the user to their chosen provider.
   There is no WuPage service account or developer-operated proxy.
4. OCR is off by default. Explicitly install the 20.5 MB OCR models, enable image
   translation, then hover a text image and use its translation button.
5. For offline translation choose Firefox local translation (experimental),
   explicitly download English -> Simplified Chinese, and translate English
   text. The language model is about 52 MB and can also be imported offline.
6. Open PDF translation from the popup, or choose a local PDF in the workspace.

Validation warnings
- The OCR page is an opaque-origin sandbox with no extension APIs. Its
  unsafe-eval CSP is required by OpenCV's generated Embind wrappers. The main
  extension pages only allow self-hosted scripts and WebAssembly compilation.
- Bergamot's original worker contains a Node.js-only fallback with eval; that
  branch is not used in browser workers. Original sources are available in the
  pinned npm package and upstream repository.
- Bundled UI innerHTML and PDF dynamic-import warnings can be reviewed in the
  included original TypeScript. OCR, webpage and image translation text are
  handled separately from the fixed interface markup.

Privacy
PRIVACY.md describes data processing. Page text goes directly to the selected
online provider, or stays on-device with the local provider. User-configured API
credentials go only to that configured provider. Settings and optional caches
are local. WuPage has no analytics or developer-operated translation service.
"""


def package_source(output: Path, revision: str = "HEAD") -> Path:
    root = Path(__file__).resolve().parent.parent
    commit = subprocess.check_output(
        ["git", "rev-parse", "--verify", f"{revision}^{{commit}}"], cwd=root, text=True
    ).strip()
    source = subprocess.check_output(["git", "archive", "--format=zip", commit], cwd=root)
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        version = json.loads(archive.read("package.json"))["version"]
        destination = output / f"wupage-{version}-firefox-source.zip"
        output.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as packaged:
            for member in archive.infolist():
                # Only tracked release source is read. Never walk the worktree.
                packaged.writestr(member, archive.read(member.filename))
            packaged.writestr("FIREFOX_BUILD.txt", BUILD_NOTES)
            packaged.writestr("SOURCE_REVISION.txt", commit + "\n")
    return destination


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("release"))
    parser.add_argument("--revision", default="HEAD")
    args = parser.parse_args()
    print(package_source(args.output, args.revision))
