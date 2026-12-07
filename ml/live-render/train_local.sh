#!/bin/zsh
# Trains LiveRender on this Mac's own GPU (Apple MPS), no Kaggle account needed: waits until MIN teacher
# photos exist, prepares the crops, then trains and exports into ~/.cache/clothseeker/live-render/runs/.
# It shares the GPU with the data collector's teacher, so both run slower meanwhile.
#
#   zsh ml/live-render/train_local.sh [min-pairs=600] [steps=6000]
set -eu
cd "${0:A:h}"
MIN=${1:-600}
STEPS=${2:-6000}
PY=$HOME/.cache/clothseeker/live-render/venv/bin/python
export PYTORCH_ENABLE_MPS_FALLBACK=1  # the warp's GridSample has no backward pass on Apple's GPU: that step runs on the CPU
DATA=${LIVE_RENDER_DATA:-$HOME/.cache/clothseeker/live-render/data}
until [[ $(ls "$DATA/targets" 2>/dev/null | wc -l) -ge $MIN ]]; do sleep 600; done
$PY prepare.py "$DATA"
OUT=$HOME/.cache/clothseeker/live-render/runs/$(date +%Y%m%d-%H%M)-mac
$PY train.py --data "$DATA" --out "$OUT" --steps "$STEPS" --batch 16 --perceptual 0.1 --every 500 --warp --export
print "trained: $OUT"
