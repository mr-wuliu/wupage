"""Build the inference worker used with @browsermt/bergamot-translator's JS API."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
PINS = json.loads((HERE / "runtime.json").read_text())
FILES = ("bergamot-translator-worker.js", "bergamot-translator-worker.wasm")


def git(directory, *args):
    return subprocess.check_output(["git", "-C", directory, *args], text=True).strip()


def checkout(directory, spec):
    if not (directory / ".git").exists():
        directory.mkdir(parents=True, exist_ok=True)
        git(directory, "init")
        git(directory, "remote", "add", "origin", spec["repository"])
        git(directory, "fetch", "--depth=1", "origin", spec["revision"])
        git(directory, "checkout", "--detach", "FETCH_HEAD")
    if git(directory, "rev-parse", "HEAD") != spec["revision"]:
        raise ValueError(f"Unexpected source revision in {directory}")


def apply_patch(directory, name):
    patch = HERE / name
    command = ["git", "-C", directory, "apply"]
    if subprocess.run([*command, "--reverse", "--check", patch], capture_output=True).returncode:
        subprocess.run([*command, "--check", patch], check=True)
        subprocess.run([*command, patch], check=True)


def manifest(output):
    def digest(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    result = {
        "inputs": {file: digest(HERE / file) for file in ("runtime.json", "build.py", "marian.patch")},
        "files": {file: digest(output / file) for file in FILES},
    }
    (output / "manifest.json").write_text(json.dumps(result, indent=2) + "\n", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work-dir", required=True, type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "vendor/bergamot")
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    work, output = args.work_dir.resolve(), args.output.resolve()
    source, sdk, build = work / "bergamot", work / "emsdk", work / "build"
    checkout(source, PINS["bergamot"])
    # The superproject's gitlinks pin each submodule, including Eigen.
    marian = source / "3rd_party/marian-dev"
    for repo, paths in [
        (source, ["3rd_party/marian-dev", "3rd_party/ssplit-cpp"]),
        (marian, ["src/3rd_party/" + name for name in ("sentencepiece", "intgemm", "onnxjs")]),
        (marian / "src/3rd_party/onnxjs", ["deps/eigen"]),
    ]:
        git(repo, "submodule", "update", "--init", "--depth=1", "--", *paths)
    apply_patch(marian, "marian.patch")
    checkout(sdk, PINS["emsdk"])
    version = PINS["emsdk"]["version"]
    subprocess.run([sdk / "emsdk", "install", version], check=True)
    subprocess.run([sdk / "emsdk", "activate", version], check=True)
    compiler = sdk / "upstream/emscripten"
    env = {**os.environ, "EMSDK": str(sdk), "EM_CONFIG": str(sdk / ".emscripten"),
           "PATH": str(compiler) + os.pathsep + os.environ["PATH"],
           "EMCC_CFLAGS": f'-ffile-prefix-map="{work}"=/wupage-build'}
    if version not in subprocess.check_output([compiler / "emcc", "--version"], env=env, text=True).splitlines()[0]:
        raise ValueError("Unexpected Emscripten compiler")
    subprocess.run([compiler / "emcmake", "cmake", "-S", source, "-B", build, "-G", "Ninja",
                    "-DGIT_SUBMODULE=OFF", "-DCOMPILE_WASM=ON", "-DWORMHOLE=OFF", "-DCMAKE_BUILD_TYPE=Release"],
                   env=env, check=True)
    subprocess.run(["cmake", "--build", build, "--target", "bergamot-translator-worker", "--parallel", str(args.jobs)],
                   env=env, check=True)
    output.mkdir(parents=True, exist_ok=True)
    for file in FILES:
        shutil.copyfile(build / file, output / file)
    manifest(output)


if __name__ == "__main__":
    main()
