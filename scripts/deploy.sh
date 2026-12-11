#!/bin/sh
# Deploy to a home server over SSH: sync the files the image needs, build it
# there, and (re)start the container.
#
#   DEPLOY_HOST=my-server scripts/deploy.sh
#
# DEPLOY_DEST is the folder on the server, relative to the home directory
# (default: daily-drip; the test bot's is daily-drip-dev). The server's .env
# and config/ are never touched. Merges to main and dev deploy themselves
# (scripts/autodeploy.sh on the server); this script is the manual way.
# On a first deploy they do not exist yet: the script builds the image, says
# what is missing, and starts nothing.
set -eu

host=${DEPLOY_HOST:?set DEPLOY_HOST to the SSH name of the server}
dest=${DEPLOY_DEST:-daily-drip}
cd "$(dirname "$0")/.."

ssh "$host" "mkdir -p '$dest' '$dest/config' && chmod 750 '$dest' && chmod 700 '$dest/config'"

# -rlt, not -a: keep the server's own owners and folder modes.
rsync -rlt --delete src fonts web "$host:$dest/"
rsync -rlt Dockerfile .dockerignore compose.yaml package.json bun.lock .env.example "$host:$dest/"

# The image tag comes from the folder's .env (IMAGE_TAG), so the test bot's build never replaces prod's.
ssh "$host" "cd '$dest' && tag=\$(sed -n 's/^IMAGE_TAG=//p' .env 2>/dev/null | tail -1) && docker build -q -t daily-drip:\${tag:-local} . >/dev/null && echo \"image built: daily-drip:\${tag:-local}\""

# The cookie is needed unless the folder's .env says OWNER_SHOP=off (a test bot).
missing=$(ssh "$host" "cd '$dest' && { [ -s .env ] || echo .env; grep -q '^OWNER_SHOP=off' .env 2>/dev/null || [ -s config/riot-cookie ] || echo config/riot-cookie; }")
if [ -n "$missing" ]; then
  echo "Not started. Missing on $host, in ~/$dest:"
  echo "$missing" | sed 's/^/  /'
  echo "See the README (Run it in Docker), then run this script again."
  exit 1
fi

ssh "$host" "cd '$dest' && chmod 600 .env && { [ ! -e config/riot-cookie ] || chmod 600 config/riot-cookie; } && DEPLOY_SHA=$(git rev-parse HEAD) docker compose up -d && docker compose ps"
