#!/bin/zsh
# LiveRender's training data, collected unattended on the Mac mini (see ml/live-render/README.md):
# once a day up to PER_DAY new AI-generated people (the Cloudflare allowance is shared with the shop),
# then the live mirror's frames for every pair, then the try-on teacher's photos, in chunks, until all
# pairs of PEOPLE people are done. Safe to stop (Ctrl-C or pkill) and start again: every step resumes.
#
#   caffeinate -i zsh ml/live-render/data/collect.sh [people] [per-day]
#
# The teacher (the local try-on model) takes most of the Mac's memory: don't run the local worker's
# try-on or the local planner at the same time.
set -u
cd "${0:A:h}/../../.."
PEOPLE=${1:-400}
PER_DAY=${2:-120}
DATA=${LIVE_RENDER_DATA:-$HOME/.cache/clothseeker/live-render/data}
mkdir -p "$DATA"
tsx() { pnpm exec tsx "$@"; }
while true; do
  today=$(date -u +%F)
  if [[ "$(cat "$DATA/people.day" 2>/dev/null)" != "$today" ]]; then
    tsx ml/live-render/data/people.ts "$PEOPLE" "$PER_DAY" && print -r -- "$today" > "$DATA/people.day"
  fi
  out=$({ tsx ml/live-render/data/inputs.ts; tsx ml/live-render/data/targets.ts 30; } 2>&1)
  print -r -- "$out"
  if tsx ml/live-render/data/progress.ts "$PEOPLE"; then
    print "collect: all done"
    break
  fi
  # Nothing to do until tomorrow's people: wait an hour and look again.
  if [[ "$out" == *'"msg":"inputs.start","pairs":0'* && "$out" == *'"msg":"targets.start","pairs":0'* ]]; then
    sleep 3600
  fi
done
