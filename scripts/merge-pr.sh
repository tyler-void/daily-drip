#!/bin/sh
# Merge a pull request the way this repo needs it (AGENTS.md: Merging): locally, dated UTC, pushed by a
# maintainer. GitHub stamps the merger's own time zone on any merge it makes (the button, `gh pr merge`,
# and the API alike, even with a Time-Zone header), and this repo's public history stays UTC.
#
#   scripts/merge-pr.sh <pull request number>
#
# Refuses unless: the pull request is open, the "test" check passed on its exact head, the working tree
# is clean, and none of its commits has a non-UTC date or a "Claude-Session:" line. GitHub marks the
# pull request merged by itself once the push lands. Needs gh, signed in as a maintainer.
set -eu

n=${1:?usage: scripts/merge-pr.sh <pull request number>}
repo=tyler-void/daily-drip
export TZ=UTC
cd "$(dirname "$0")/.."

state=$(gh pr view "$n" --json state --jq .state)
[ "$state" = OPEN ] || { echo "#$n is $state, not open"; exit 1; }
base=$(gh pr view "$n" --json baseRefName --jq .baseRefName)
head=$(gh pr view "$n" --json headRefOid --jq .headRefOid)
title=$(gh pr view "$n" --json title --jq .title)
case $base in dev | main) ;; *) echo "#$n targets $base; only dev and main are merged here"; exit 1 ;; esac

ci=$(gh api "repos/$repo/commits/$head/check-runs?check_name=test" --jq '[.check_runs[] | select(.status == "completed")] | max_by(.completed_at) | .conclusion // "pending"')
[ "$ci" = success ] || { echo "#$n: CI on $(echo "$head" | cut -c1-7) is '$ci', not success"; exit 1; }

[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "the working tree has changes; commit or stash them first"; exit 1; }

git fetch -q origin "+refs/heads/$base:refs/remotes/origin/$base" "+refs/pull/$n/head:refs/remotes/origin/pr/$n"
[ "$(git rev-parse "origin/pr/$n")" = "$head" ] || { echo "#$n moved while fetching; run again"; exit 1; }

# Every commit the pull request brings: UTC dates only, no session lines.
bad_dates=$(git log --format='%h %ai | %ci' "origin/$base..$head" | grep -v '+0000 | .*+0000$' || true)
[ -z "$bad_dates" ] || { printf 'commits not dated UTC (re-date them, keeping their authors):\n%s\n' "$bad_dates"; exit 1; }
sessions=$(git log --format='%h %B' "origin/$base..$head" | grep -c '^Claude-Session:' || true)
[ "$sessions" = 0 ] || { echo "commits carry Claude-Session lines; remove them first"; exit 1; }

back=$(git symbolic-ref --quiet --short HEAD || git rev-parse HEAD)
git switch -q "$base" 2>/dev/null || git switch -q -c "$base" "origin/$base"
git merge -q --ff-only "origin/$base"
git merge -q --no-ff -m "Merge pull request #$n: $title" "$head"
git push -q origin "$base"
echo "merged #$n into $base as $(git rev-parse --short HEAD) ($(git log -1 --format=%ci))"
git switch -q "$back" 2>/dev/null || true
