"""Step 3c: trains LiveRender on Kaggle's free GPUs, from this Mac.

  1. uploads the prepared crops (prepare.py) as a PRIVATE Kaggle dataset (a new version each time),
  2. pushes a private script (model.py + train.py joined into one file, which Kaggle needs) and runs it
     on a free GPU,
  3. waits, then downloads what it made (the weights, the browser's ONNX file, samples, the log) to
     ~/.cache/clothseeker/live-render/runs/<time>/.

Needs a Kaggle account and its API token in ~/.kaggle/kaggle.json (kaggle.com -> Settings -> API ->
Create New Token; keep it private, never in the repo). The data is AI-generated people only.

  python ml/live-render/kaggle_train.py [--steps 20000] [--perceptual 0.1] [--dry-run]

--dry-run builds the script and runs it here for a few steps instead (checks it before using GPU time).
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = Path.home() / ".cache/clothseeker/live-render"
DATA = Path(os.environ.get("LIVE_RENDER_DATA", CACHE / "data"))
DATASET_SLUG = "clothseeker-live-render-data"
KERNEL_SLUG = "clothseeker-live-render-train"
KAGGLE = str(Path(sys.executable).parent / "kaggle")

# Prepended to the joined script: finds the data wherever Kaggle mounts it, installs what its image lacks.
HEADER = '''
import glob, subprocess, sys
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "onnx==1.17.0"], check=False)
_crops = sorted(glob.glob("/kaggle/input/**/crops", recursive=True)) if not ARGS_DATA else [ARGS_DATA + "/crops"]
if not _crops:
    raise SystemExit("no crops folder in the dataset")
sys.argv = [sys.argv[0], "--data", _crops[0][: -len("/crops")], "--out", ARGS_OUT] + ARGS_TRAIN
'''


def run(*args: str, capture: bool = False) -> str:
    result = subprocess.run([KAGGLE, *args], check=True, text=True, capture_output=capture)
    return result.stdout if capture else ""


def username() -> str:
    token = Path.home() / ".kaggle/kaggle.json"
    if not token.exists():
        raise SystemExit("Kaggle token missing: kaggle.com -> Settings -> API -> Create New Token, then move kaggle.json to ~/.kaggle/ (chmod 600)")
    return json.loads(token.read_text())["username"]


def joined_script(data: str, out: str, train_args: list[str]) -> str:
    """model.py and train.py as one file (Kaggle scripts are single files), set to run with these arguments."""
    model = (HERE / "model.py").read_text()
    train = (HERE / "train.py").read_text().replace("from model import IN_CHANNELS, HalfPrecision, LiveRender, parameter_count\n", "")
    settings = f"ARGS_DATA = {data!r}\nARGS_OUT = {out!r}\nARGS_TRAIN = {train_args!r}\n"
    # The header runs first; `from __future__`-free files, so plain joining is safe.
    return settings + HEADER + "\n# ---- model.py ----\n" + model + "\n# ---- train.py ----\n" + train


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--steps", type=int, default=20000)
    parser.add_argument("--perceptual", type=float, default=0.1)
    parser.add_argument("--batch", type=int, default=32)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    train_args = ["--steps", str(args.steps), "--perceptual", str(args.perceptual), "--batch", str(args.batch), "--export"]
    crops = DATA / "crops"
    pairs = len(list(crops.glob("*.npz")))
    if pairs == 0:
        raise SystemExit("no crops: run prepare.py first")

    if args.dry_run:
        out = CACHE / "runs" / "dry-run"
        shutil.rmtree(out, ignore_errors=True)
        script = out.parent / "dry-run.py"
        script.parent.mkdir(parents=True, exist_ok=True)
        short = ["--steps", "20", "--every", "10", "--batch", "2", "--perceptual", str(args.perceptual), "--export"]
        script.write_text(joined_script(str(DATA), str(out), short))
        subprocess.run([sys.executable, str(script)], check=True)
        print(json.dumps({"msg": "kaggle.dry_run_ok", "out": str(out)}))
        return

    user = username()
    stage = CACHE / "kaggle"
    # 1. The data, as a private dataset (crops/ is zipped and unzipped by Kaggle).
    dataset = stage / "dataset"
    shutil.rmtree(dataset, ignore_errors=True)
    dataset.mkdir(parents=True)
    shutil.copytree(crops, dataset / "crops")
    (dataset / "dataset-metadata.json").write_text(json.dumps({"title": DATASET_SLUG, "id": f"{user}/{DATASET_SLUG}", "licenses": [{"name": "other"}]}))
    existing = run("datasets", "list", "--mine", "--search", DATASET_SLUG, "--csv", capture=True)
    if f"{user}/{DATASET_SLUG}" in existing:
        run("datasets", "version", "-p", str(dataset), "-m", f"{pairs} pairs", "--dir-mode", "zip")
    else:
        run("datasets", "create", "-p", str(dataset), "--dir-mode", "zip")
    print(json.dumps({"msg": "kaggle.data_uploaded", "pairs": pairs}), flush=True)
    time.sleep(60)  # Kaggle processes a new dataset version before kernels can see it.

    # 2. The training script, private, on a free GPU.
    kernel = stage / "kernel"
    shutil.rmtree(kernel, ignore_errors=True)
    kernel.mkdir(parents=True)
    (kernel / "run.py").write_text(joined_script("", "/kaggle/working/out", train_args))
    metadata = {
        "id": f"{user}/{KERNEL_SLUG}",
        "title": KERNEL_SLUG,
        "code_file": "run.py",
        "language": "python",
        "kernel_type": "script",
        "is_private": True,
        "enable_gpu": True,
        "enable_internet": True,
        "dataset_sources": [f"{user}/{DATASET_SLUG}"],
        "competition_sources": [],
        "kernel_sources": [],
    }
    (kernel / "kernel-metadata.json").write_text(json.dumps(metadata, indent=2))
    run("kernels", "push", "-p", str(kernel), "--accelerator", "NvidiaTeslaT4")
    print(json.dumps({"msg": "kaggle.started", "kernel": metadata["id"]}), flush=True)

    # 3. Wait, then fetch what it made.
    while True:
        time.sleep(120)
        status = run("kernels", "status", metadata["id"], capture=True).lower()
        print(json.dumps({"msg": "kaggle.status", "status": status.strip()[-80:]}), flush=True)
        if "complete" in status or "error" in status or "cancel" in status:
            break
    out = CACHE / "runs" / time.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True)
    run("kernels", "output", metadata["id"], "-p", str(out))
    print(json.dumps({"msg": "kaggle.done", "ok": "complete" in status, "out": str(out)}))


if __name__ == "__main__":
    main()
