"""Step 3c: trains LiveRender on Kaggle's free GPUs, from this Mac.

  1. uploads the prepared crops (prepare.py) as a PRIVATE Kaggle dataset (a new version each time),
  2. pushes a private script (model.py + train.py joined into one file, which Kaggle needs) and runs it
     on a free GPU,
  3. waits, then downloads what it made (the weights, the browser's ONNX file, samples, the log) to
     ~/.cache/clothseeker/live-render/runs/<time>/.

Needs a Kaggle account and its API token in ~/.kaggle/access_token (kaggle.com -> Settings -> API ->
Generate New Token) or a legacy ~/.kaggle/kaggle.json; keep it private (chmod 600), never in the repo. The data is AI-generated people only.

  python ml/live-render/kaggle_train.py [--steps 20000] [--perceptual 0.1] [--in-place] [--dry-run]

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
import glob, os, subprocess, sys
import torch
if not ARGS_DATA and not torch.cuda.is_available():
    # Kaggle gives GPUs (and internet) only to phone-verified accounts; on the CPU a run would take days.
    raise SystemExit("no GPU: verify the Kaggle account's phone number (kaggle.com -> Settings), then run again")
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "onnx==1.17.0"], check=False)
if ARGS_DATA:
    _data = ARGS_DATA
else:
    # Kaggle unpacks the uploaded crops.zip at the dataset's root or in a crops/ folder: accept either.
    _npz = sorted(glob.glob("/kaggle/input/**/*.npz", recursive=True))
    if not _npz:
        raise SystemExit("no crops in the dataset")
    _found = os.path.dirname(_npz[0])
    if os.path.basename(_found) == "crops":
        _data = os.path.dirname(_found)
    else:
        _data = "/tmp/live-render-data"  # outside /kaggle/working, so the crops aren't copied into the output
        os.makedirs(_data, exist_ok=True)
        if not os.path.exists(_data + "/crops"):
            os.symlink(_found, _data + "/crops")
sys.argv = [sys.argv[0], "--data", _data, "--out", ARGS_OUT] + ARGS_TRAIN
'''


def run(*args: str, capture: bool = False) -> str:
    result = subprocess.run([KAGGLE, *args], check=True, text=True, capture_output=capture)
    return result.stdout if capture else ""


def username() -> str:
    legacy = Path.home() / ".kaggle/kaggle.json"
    if legacy.exists():
        return json.loads(legacy.read_text())["username"]
    # A new-style API token (~/.kaggle/access_token or KAGGLE_API_TOKEN) holds no username: the CLI looks it up.
    if (Path.home() / ".kaggle/access_token").exists() or os.environ.get("KAGGLE_API_TOKEN"):
        for line in run("config", "view", capture=True).splitlines():
            if line.strip().startswith("- username:"):
                name = line.split(":", 1)[1].strip()
                if name and name != "None":
                    return name
        raise SystemExit("Kaggle token not accepted: generate a new one at kaggle.com -> Settings -> API")
    raise SystemExit(
        "Kaggle token missing: kaggle.com -> Settings -> API -> Generate New Token, save it to ~/.kaggle/access_token"
        " (chmod 600); or a legacy kaggle.json in ~/.kaggle/"
    )


def joined_script(data: str, out: str, train_args: list[str]) -> str:
    """model.py and train.py as one file (Kaggle scripts are single files), set to run with these arguments."""
    model = (HERE / "model.py").read_text()
    train = (HERE / "train.py").read_text().replace("from model import IN_CHANNELS, LiveRender, parameter_count\n", "")
    settings = f"ARGS_DATA = {data!r}\nARGS_OUT = {out!r}\nARGS_TRAIN = {train_args!r}\n"
    # The header runs first; `from __future__`-free files, so plain joining is safe.
    return settings + HEADER + "\n# ---- model.py ----\n" + model + "\n# ---- train.py ----\n" + train


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--steps", type=int, default=20000)
    parser.add_argument("--perceptual", type=float, default=0.1)
    parser.add_argument("--batch", type=int, default=32)
    parser.add_argument("--in-place", action="store_true", help="the first, repainting model instead of the warp model")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    train_args = ["--steps", str(args.steps), "--perceptual", str(args.perceptual), "--batch", str(args.batch), "--export"]
    if not args.in_place:
        train_args.append("--warp")
    crops = DATA / "crops"
    pairs = len(list(crops.glob("*.npz")))
    if pairs == 0:
        raise SystemExit("no crops: run prepare.py first")

    if args.dry_run:
        out = CACHE / "runs" / "dry-run"
        shutil.rmtree(out, ignore_errors=True)
        script = out.parent / "dry-run.py"
        script.parent.mkdir(parents=True, exist_ok=True)
        short = ["--steps", "20", "--every", "10", "--batch", "2", "--perceptual", str(args.perceptual), "--export"] + (["--warp"] if "--warp" in train_args else [])
        script.write_text(joined_script(str(DATA), str(out), short))
        # Apple's GPU can't train through the warp's GridSample: PyTorch runs that one step on the CPU instead.
        subprocess.run([sys.executable, str(script)], check=True, env={**os.environ, "PYTORCH_ENABLE_MPS_FALLBACK": "1"})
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
        try:
            status = run("kernels", "status", metadata["id"], capture=True).lower()
        except subprocess.CalledProcessError:
            continue  # the network dropped (the Mac slept, Wi-Fi): ask again next time
        if "kernelworkerstatus." not in status:
            continue
        print(json.dumps({"msg": "kaggle.status", "status": status.strip()[-80:]}), flush=True)
        if "complete" in status or "error" in status or "cancel" in status:
            break
    out = CACHE / "runs" / time.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True)
    run("kernels", "output", metadata["id"], "-p", str(out))
    ok = "complete" in status
    print(json.dumps({"msg": "kaggle.done", "ok": ok, "out": str(out)}))
    if not ok:
        raise SystemExit(f"the Kaggle run failed: see the log in {out}")


if __name__ == "__main__":
    main()
