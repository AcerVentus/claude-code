#!/usr/bin/env bash
# Makes sure the day's update check has run, and sees a build it starts through.
#
#   scripts/update-watch.sh
#
# GitHub does not promise to start a scheduled run, and skips most of them in a fork,
# so the update job (.github/workflows/ventus-upstream-sync.yml) cannot be left to its
# schedule alone. This script:
#
#   1. takes the update job's run on main that is still going, or was started since
#      15:00 UTC (Mozilla publishes before then), or else starts one;
#   2. waits for it. When it ends with jobs GitHub cancelled before they began, which
#      is what it does when it has no Mac to give, it starts those jobs again;
#   3. prints a short report that ends in one line starting with VERDICT.
#
# It needs the gh command, signed in with access to the repository's Actions. It can
# be stopped and run again: it finds the same run and carries on.
set -u

REPO=${VENTUS_REPO:-AcerVentus/claude-code}
WORKFLOW=ventus-upstream-sync.yml

api() { gh api "$@"; }
say() { printf '%s\n' "$*"; }

since=$(date -u +%Y-%m-%dT15:00:00Z)
if [[ $(date -u +%Y-%m-%dT%H:%M:%SZ) < $since ]]; then
  since=$(date -u -d yesterday +%Y-%m-%dT15:00:00Z)
fi

find_run() {
  api "repos/$REPO/actions/workflows/$WORKFLOW/runs?branch=main&per_page=10" \
    --jq "[.workflow_runs[] | select(.status != \"completed\" or .created_at >= \"$1\")][0].id // empty"
}

run=$(find_run "$since")
if [ -z "$run" ]; then
  started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  api -X POST "repos/$REPO/actions/workflows/$WORKFLOW/dispatches" -f ref=main >/dev/null || {
    say "VERDICT: FAILED to start the update job"; exit 1; }
  for _ in $(seq 24); do
    sleep 5
    run=$(find_run "$started")
    [ -n "$run" ] && break
  done
  [ -n "$run" ] || { say "VERDICT: FAILED the update job was started but no run appeared"; exit 1; }
  say "Started the update job: run $run."
else
  say "Using the update job's run $run."
fi

jobs() { api "repos/$REPO/actions/runs/$run/jobs?per_page=100" --jq "$1"; }

requeued=0
waited=0
while :; do
  until [ "$(api "repos/$REPO/actions/runs/$run" --jq .status 2>/dev/null)" = completed ]; do
    if [ "$waited" -lt 180 ]; then sleep 15; waited=$((waited + 15)); else sleep 120; fi
  done
  conclusion=$(api "repos/$REPO/actions/runs/$run" --jq .conclusion)
  [ "$conclusion" = success ] && break
  failed=$(jobs '[.jobs[] | select(.conclusion == "failure") | .name] | join("; ")')
  [ -n "$failed" ] && break
  unstarted=$(jobs '[.jobs[] | select(.conclusion == "cancelled" and (.steps | length) == 0) | .name] | join("; ")')
  [ -n "$unstarted" ] || break
  if api -X POST "repos/$REPO/actions/runs/$run/rerun-failed-jobs" >/dev/null 2>&1; then
    requeued=$((requeued + 1))
  fi
  sleep 60
done
[ "$requeued" -gt 0 ] && say "Started cancelled jobs again $requeued time(s)."

# What the check found. A job's log is whatever the job printed: only these lines
# of it are shown, cut short.
check=$(jobs '[.jobs[] | select(.name | startswith("Check for a new Firefox")) | .id][0] // empty')
if [ -n "$check" ]; then
  api "repos/$REPO/actions/jobs/$check/logs" 2>/dev/null \
    | grep -aE 'is the latest|Nothing to (do|build)|is out \(pinned|Not this time|There is no release|has no package|Committed |::error::|FAILED' \
    | cut -c30-200 | head -8
fi

built=$(jobs '[.jobs[] | select((.name | contains("Build (")) and .conclusion == "success")] | length')
if [ "${built:-0}" -gt 0 ]; then
  jobs '.jobs[] | select(.name | test("Test on|test on|Publish")) | "\(.conclusion) | \(.name) | job \(.id)"'
  api "repos/$REPO/releases/latest" --jq '"Latest release: \(.tag_name), \(.html_url)", (.assets[] | "  \(.name)")'
fi

if [ "$conclusion" = success ] && [ "${built:-0}" -eq 0 ]; then
  say "VERDICT: CURRENT"
elif [ "$conclusion" = success ]; then
  say "VERDICT: RELEASED"
else
  say "VERDICT: FAILED run $run ended $conclusion${failed:+: $failed}"
fi
