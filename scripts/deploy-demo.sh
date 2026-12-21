#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Puts a version of AXti.me RM on a public demo server (docs/public-demo.md) from a git checkout.
# Install it once as /usr/local/bin/deploy-demo, then:
#   sudo deploy-demo <branch, tag, commit or pr/number>
#   sudo deploy-demo            (shows what is deployed)
# If the new version doesn't build or come up, the one before is put back and this exits with 1.
#
# Only for a demo: when a version can't open the data that is there, it starts a fresh demo and
# throws the old data away. Never point it at a server with a club's real data.
set -euo pipefail
app=${DEPLOY_DEMO_APP:-/opt/axtime-rm}
data=${DEPLOY_DEMO_DATA:-/var/lib/axtime}
health=${DEPLOY_DEMO_HEALTH:-http://127.0.0.1:5181/api/v1/health}
export PATH=/usr/local/bin:/usr/bin:/bin

[ "$(id -u)" = 0 ] || { echo "Run it with sudo: sudo deploy-demo <ref>" >&2; exit 2; }
cd "$app"
# git and npm run as the checkout's owner, never as root, so a package's install script doesn't
# get root directly. The checkout must belong to a user without sudo (docs/public-demo.md): a
# hostile package could use a user's sudo to get root, so this refuses one that has it.
builder=$(stat -c %U "$app")
[ "$builder" != root ] || { echo "$app belongs to root; give it to a build user." >&2; exit 2; }
if grep -q 'may run the following' <<<"$(LC_ALL=C sudo -n -l -U "$builder" 2>/dev/null || true)"; then
  echo "$builder, who owns $app, can use sudo; give the checkout to a build user without it." >&2
  exit 2
fi
as_builder() { sudo -u "$builder" -H env PATH="$PATH" "$@"; }
git() { as_builder git -c advice.detachedHead=false "$@"; }
deployed() {
  echo "Commit:  $(git log -1 --format='%h %s')"
  echo "Version: $(curl -fsS --max-time 5 "$health" 2>/dev/null | grep -o '"version":"[^"]*"' | head -1 | cut -d'"' -f4 || echo 'not running')"
}

if [ $# = 0 ]; then deployed; exit; fi
if [ $# != 1 ] || [[ $1 == -* ]]; then echo "Usage: sudo deploy-demo <branch, tag, commit or pr/number>" >&2; exit 2; fi
exec 9>/run/deploy-demo.lock
flock -n 9 || { echo "Another deploy is running." >&2; exit 2; }

ref=$1
git fetch -q --force --tags --prune origin '+refs/heads/*:refs/remotes/origin/*'
if [[ $ref =~ ^pr/([0-9]+)$ ]]; then
  # A pull request's code runs on this server with the build user's rights, forks included:
  # deploy only one someone has read.
  git fetch -q origin "pull/${BASH_REMATCH[1]}/head"
  target=$(git rev-parse FETCH_HEAD)
else
  target=$(git rev-parse -q --verify "refs/remotes/origin/$ref^{commit}" ||
    git rev-parse -q --verify "refs/tags/$ref^{commit}" ||
    git rev-parse -q --verify "$ref^{commit}") || { echo "No branch, tag or commit called $ref." >&2; exit 2; }
fi
previous=$(git rev-parse HEAD)

build() { # commit
  git checkout -q --force "$1" &&
    as_builder npm ci --no-audit --no-fund --loglevel=error &&
    as_builder env NODE_OPTIONS=--max-old-space-size=1024 npm run build --silent >/dev/null
}
# The service runs the Node that install-service wrote into its unit; a new pin in .node-version
# needs that Node installed and install-service run again (docs/public-demo.md).
check_node() {
  local want have
  want=$(cat .node-version 2>/dev/null || true)
  have=$(systemctl show axtime -p ExecStart --value | grep -o 'node-v[0-9.]*' | head -1 || true)
  if [ -n "$want" ] && [ -n "$have" ] && [ "node-v$want" != "$have" ]; then
    echo "Note: this version asks for Node $want, but the service runs ${have#node-}." >&2
  fi
}
restarts() { systemctl show axtime -p NRestarts --value; }
# Waits for the site: up to 2 minutes, since a start may make a backup first, but not for a
# version that keeps crashing.
healthy() {
  local end=$((SECONDS + 120)) before
  before=$(restarts)
  while [ $SECONDS -lt $end ]; do
    sleep 2
    if systemctl is-active -q axtime && curl -fsS --max-time 5 -o /dev/null "$health" 2>/dev/null; then return 0; fi
    if [ $(($(restarts) - before)) -ge 3 ]; then return 1; fi
  done
  return 1
}
# The service's data files; everything else in the data folder (config, backups) stays.
data_files=( \( -name 'axtime.db*' -o -name 'activity.db*' -o -name photos \) )
# Done as the service's user, not root, in a folder that user can write to: root following a link
# made there could hand that user any folder.
as_axtime() { sudo -u axtime "$@"; }
# The demo's data is made up, and RM builds it again. A version that can't open the data that is
# there (older than the last one, say) gets a fresh demo; the old data waits in replaced-data, and
# goes back if the fresh demo doesn't start either (the version is broken, not the data).
set_aside() {
  as_axtime rm -rf "$data/replaced-data"
  as_axtime mkdir -m 700 "$data/replaced-data"
  as_axtime find "$data" -mindepth 1 -maxdepth 1 "${data_files[@]}" -exec mv -t "$data/replaced-data" {} +
}
put_back() {
  as_axtime find "$data" -mindepth 1 -maxdepth 1 "${data_files[@]}" -exec rm -rf {} +
  as_axtime find "$data/replaced-data" -mindepth 1 -maxdepth 1 -exec mv -t "$data" {} +
}
# A fresh demo club takes up to a minute to add; until then visitors see an empty site.
demo_ready() {
  local end=$((SECONDS + 90))
  while [ $SECONDS -lt $end ]; do
    # Not a pipe: grep -q stops reading early, and pipefail would then count curl's broken pipe.
    if grep -q '"timer":{"running":true' <<<"$(curl -fsS --max-time 5 "${health%health}demo" 2>/dev/null || true)"; then return 0; fi
    sleep 2
  done
  echo "RM is running, but the demo timer didn't start." >&2
  return 1
}
# Up, with the demo timer running, and still up then: a version that answers once and then
# crashes while it adds the demo club, or never starts the timer, is not deployed.
up() {
  local count
  healthy || return 1
  count=$(restarts)
  demo_ready || return 1
  [ "$(restarts)" = "$count" ] && systemctl is-active -q axtime
}
start() {
  systemctl restart axtime || true
  if up; then return 0; fi
  echo "It didn't start with the demo data that is there; trying a fresh demo."
  systemctl stop axtime
  set_aside
  systemctl start axtime || true
  if up; then return 0; fi
  echo "A fresh demo didn't start either; putting the demo data back."
  systemctl stop axtime
  put_back
  return 1
}

echo "Deploying $ref ($(git log -1 --format='%h %s' "$target"))"
if build "$target"; then
  check_node
  if start; then echo "Deployed."; deployed; exit 0; fi
  journalctl -u axtime -n 15 --no-pager >&2
  echo "The new version didn't come up. Putting back ${previous:0:7}." >&2
  if ! { build "$previous" && start; }; then echo "The old version didn't come up either: see journalctl -u axtime" >&2; exit 1; fi
else
  echo "The build failed. Putting back ${previous:0:7}." >&2
  if ! { build "$previous" && start; }; then echo "The old version didn't come back: see journalctl -u axtime" >&2; exit 1; fi
fi
deployed
exit 1
