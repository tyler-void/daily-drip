#!/bin/sh
# Pull-based deploy (spec: Environments). A systemd timer on the server runs this every minute.
#
# Each environment follows one branch and lives in its own folder, with its own .env, config/ and
# data volume (compose.yaml explains the names):
#   prod: main -> ~/daily-drip          dev: dev -> ~/daily-drip-dev
#
# When a branch's tip moves and GitHub's CI check "test" passed on that exact commit, that commit's
# files are copied into the folder, its image is built, and the container restarts. If the new
# container does not log "running" within two minutes, the previous image is put back.
#
# Nothing reaches into this machine and no secret lives in GitHub: CI runs on GitHub's runners, and
# code from a pull request never runs here, only what was merged and passed CI.
#
# Install a reviewed copy outside the repo (a merge must not be able to change the deployer itself):
#   install -m 755 scripts/autodeploy.sh ~/.local/bin/daily-drip-autodeploy
# Pause one environment: touch ~/<folder>/.autodeploy-off   Logs: journalctl --user -u daily-drip-autodeploy
set -eu

REPO=tyler-void/daily-drip
STATE="$HOME/.cache/daily-drip-autodeploy"
SRC="$STATE/repo.git"
mkdir -p "$STATE"
exec 9>"$STATE/lock"
flock -n 9 || exit 0

[ -d "$SRC" ] || git clone -q --bare "https://github.com/$REPO.git" "$SRC"

# success | failure | pending, for the "test" check on one commit (GitHub's public API, no token).
ci_of() {
  curl -fsS --max-time 20 -H 'Accept: application/vnd.github+json' \
    "https://api.github.com/repos/$REPO/commits/$1/check-runs?check_name=test" |
    python3 -c '
import json, sys
runs = json.load(sys.stdin).get("check_runs", [])
if not runs:
    print("pending")
else:
    run = max(runs, key=lambda r: r.get("started_at") or "")
    print("pending" if run["status"] != "completed" else ("success" if run["conclusion"] == "success" else "failure"))'
}

# A value from the folder's .env (the last one wins, like Compose), or the default.
env_of() { v=$(sed -n "s/^$1=//p" "$2/.env" | tail -1); echo "${v:-$3}"; }

# Waits up to 2 minutes for the container to log "running"; fails if it stops or restarts.
healthy() {
  dir=$1 since=$2
  for _ in $(seq 24); do
    sleep 5
    id=$(cd "$dir" && docker compose ps -q) || return 1
    [ -n "$id" ] || return 1
    restarts=$(docker inspect -f '{{.RestartCount}}' "$id")
    [ "$restarts" = 0 ] || return 1
    docker logs --since "$since" "$id" 2>&1 | grep -q 'running; press Ctrl+C' && return 0
  done
  return 1
}

deploy() {
  name=$1 branch=$2 dir="$HOME/$3"
  [ -s "$dir/.env" ] || return 0
  [ ! -e "$dir/.autodeploy-off" ] || return 0
  sha=$(git ls-remote "https://github.com/$REPO.git" "refs/heads/$branch" | cut -f1)
  [ -n "$sha" ] || { echo "$name: branch $branch not found"; return 0; }
  short=$(echo "$sha" | cut -c1-7)
  [ "$sha" != "$(cat "$dir/.deployed-sha" 2>/dev/null)" ] || return 0
  [ "$sha" != "$(cat "$dir/.failed-sha" 2>/dev/null)" ] || return 0

  ci=$(ci_of "$sha") || { echo "$name: could not read CI for $short; trying again next minute"; return 0; }
  case $ci in
    pending) return 0 ;;
    failure)
      echo "$name: CI failed on $branch at $short; not deploying it"
      echo "$sha" >"$dir/.failed-sha"
      return 0
      ;;
  esac

  git -C "$SRC" fetch -q origin "+refs/heads/$branch:refs/heads/$branch"
  [ "$(git -C "$SRC" rev-parse "refs/heads/$branch")" = "$sha" ] || { echo "$name: $branch moved while fetching; next minute"; return 0; }

  echo "$name: deploying $branch at $short"
  tmp=$(mktemp -d)
  git -C "$SRC" archive "$sha" src fonts web Dockerfile .dockerignore compose.yaml package.json bun.lock .env.example | tar -x -C "$tmp"
  rsync -rlt --delete "$tmp/src" "$tmp/fonts" "$tmp/web" "$dir/"
  rsync -rlt "$tmp/Dockerfile" "$tmp/.dockerignore" "$tmp/compose.yaml" "$tmp/package.json" "$tmp/bun.lock" "$tmp/.env.example" "$dir/"
  rm -rf "$tmp"

  tag=$(env_of IMAGE_TAG "$dir" local)
  previous=$(cat "$dir/.deployed-sha" 2>/dev/null || true)
  if docker image inspect "daily-drip:$tag" >/dev/null 2>&1; then docker tag "daily-drip:$tag" "daily-drip:$tag-prev"; fi
  if ! (cd "$dir" && docker build -q -t "daily-drip:$tag" . >/dev/null); then
    echo "$name: build failed at $short; the running container is untouched"
    echo "$sha" >"$dir/.failed-sha"
    return 0
  fi

  since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  (cd "$dir" && DEPLOY_SHA=$sha docker compose up -d --quiet-pull >/dev/null 2>&1)
  if healthy "$dir" "$since"; then
    echo "$sha" >"$dir/.deployed-sha"
    rm -f "$dir/.failed-sha"
    echo "$name: $short is running"
    return 0
  fi

  echo "$name: $short did not come up; putting the previous image back"
  echo "$sha" >"$dir/.failed-sha"
  if docker image inspect "daily-drip:$tag-prev" >/dev/null 2>&1; then
    docker tag "daily-drip:$tag-prev" "daily-drip:$tag"
    (cd "$dir" && DEPLOY_SHA=$previous docker compose up -d >/dev/null 2>&1) || echo "$name: the rollback failed too; check the container"
  fi
}

deploy prod main daily-drip
deploy dev dev daily-drip-dev
