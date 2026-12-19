#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Sets up a computer to work on AXti.me RM from source: installs Git and the Node.js version the
# code asks for (.node-version), clones the repository (a branch or pull request if you name one)
# and runs `npm ci`. For development and testing a branch; to run RM at an event, install a
# release instead (docs/raspberry-pi.md, docs/quick-start.md).
#
# Works on Raspberry Pi OS (64-bit), Debian, Ubuntu, Fedora, Arch, openSUSE and macOS. Safe to run
# again: it skips what's already there and updates the checkout.
#
#   curl -fsSL https://raw.githubusercontent.com/AXtime/axtime-rm/main/scripts/dev-setup.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/AXtime/axtime-rm/main/scripts/dev-setup.sh | sh -s -- --branch my-branch
#
# Run with --help for the options.
set -eu

REPO_URL='https://github.com/AXtime/axtime-rm.git'
BRANCH=''
PR=''
DIR="$HOME/axtime-rm"
NODE_VERSION=''
RUN_NPM=1
NODE_DIST='https://nodejs.org/dist'
NODE_HOME="$HOME/.local/share/axtime-dev"
BIN_DIR="$HOME/.local/bin"

say() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die() {
  printf '\nError: %s\n' "$*" >&2
  exit 1
}
have() { command -v "$1" >/dev/null 2>&1; }

usage() {
  cat <<'EOF'
Usage: dev-setup.sh [options]

Installs Git and Node.js, clones AXti.me RM and runs npm ci.

Options:
  --branch <name>        Check out this branch (default: the repository's default branch)
  --pr <number>          Check out this pull request instead of a branch
  --dir <path>           Where to clone (default: ~/axtime-rm)
  --repo <url>           Repository to clone (default: https://github.com/AXtime/axtime-rm.git)
  --node-version <ver>   Node.js version to install (default: the checkout's .node-version)
  --no-npm               Don't run npm ci
  -h, --help             Show this help

Through a pipe, pass options after "sh -s --":
  curl -fsSL https://raw.githubusercontent.com/AXtime/axtime-rm/main/scripts/dev-setup.sh | sh -s -- --pr 123
EOF
}

need_value() {
  [ "$#" -ge 2 ] && [ -n "$2" ] || die "$1 needs a value (see --help)."
}

# Everything runs from main, called on the last line, so a download through `curl | sh` that
# stops partway runs nothing.
main() {

while [ "$#" -gt 0 ]; do
  case "$1" in
    --branch) need_value "$@"; BRANCH=$2; shift 2 ;;
    --pr) need_value "$@"; PR=$2; shift 2 ;;
    --dir) need_value "$@"; DIR=$2; shift 2 ;;
    --repo) need_value "$@"; REPO_URL=$2; shift 2 ;;
    --node-version) need_value "$@"; NODE_VERSION=${2#v}; shift 2 ;;
    --no-npm) RUN_NPM=0; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "Unknown option: $1 (see --help)." ;;
  esac
done

[ -n "$BRANCH" ] && [ -n "$PR" ] && die 'Use --branch or --pr, not both.'
if [ -n "$PR" ]; then
  case "$PR" in
    *[!0-9]*) die "--pr takes a pull request number, like --pr 123." ;;
  esac
fi
case "$DIR" in
  "~"/*) DIR="$HOME/${DIR#\~/}" ;;
esac

# --- What computer is this? --------------------------------------------------------------------

OS=$(uname -s)
case "$OS" in
  Linux) NODE_OS=linux ;;
  Darwin) NODE_OS=darwin ;;
  *) die "This script is for Linux, Raspberry Pi OS and macOS (found $OS). On Windows, see CONTRIBUTING.md." ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) NODE_ARCH=x64 ;;
  aarch64 | arm64) NODE_ARCH=arm64 ;;
  armv6l | armv7l | armhf)
    die 'This is a 32-bit ARM system, and Node.js 26 has no 32-bit ARM build. On a Raspberry Pi, flash Raspberry Pi OS Lite (64-bit) and run this again.'
    ;;
  *) die "Node.js has no build for this processor ($(uname -m))." ;;
esac

# A 64-bit kernel can run a 32-bit Raspberry Pi OS; Node.js's arm64 build won't run there.
if [ "$NODE_OS" = linux ] && [ "$NODE_ARCH" = arm64 ] && have dpkg; then
  if [ "$(dpkg --print-architecture)" = armhf ]; then
    die 'This Pi runs the 32-bit Raspberry Pi OS (armhf). Flash Raspberry Pi OS Lite (64-bit) and run this again.'
  fi
fi

if [ "$(id -u)" -eq 0 ]; then
  SUDO=''
  note 'Running as root: Node.js and the checkout go in root'"'"'s home. A normal user is usually better.'
elif have sudo; then
  SUDO='sudo'
else
  SUDO=''
fi

as_root() {
  if [ -n "$SUDO" ]; then
    $SUDO "$@"
  elif [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    die "Installing system packages needs root, and sudo isn't installed. Install them yourself: $*"
  fi
}

# --- Git, curl and xz --------------------------------------------------------------------------

install_linux_packages() {
  if have apt-get; then
    as_root apt-get update
    as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y git curl ca-certificates xz-utils
  elif have dnf; then
    as_root dnf install -y git curl ca-certificates xz tar
  elif have pacman; then
    as_root pacman -Sy --needed --noconfirm git curl ca-certificates xz tar
  elif have zypper; then
    as_root zypper --non-interactive install git curl ca-certificates xz tar
  else
    die 'No apt-get, dnf, pacman or zypper found. Install git, curl and xz yourself, then run this again.'
  fi
}

say 'Checking for Git'
if [ "$NODE_OS" = linux ]; then
  if have git && have curl && have xz && have tar; then
    note "Found $(git --version)"
  else
    note 'Installing git, curl and xz with the system package manager'
    install_linux_packages
    note "Installed $(git --version)"
  fi
else
  # On a Mac, /usr/bin/git is only a stub until the Command Line Tools are installed.
  if xcode-select -p >/dev/null 2>&1 && git --version >/dev/null 2>&1; then
    note "Found $(git --version)"
  elif have brew; then
    note 'Installing git with Homebrew'
    brew install git
  else
    xcode-select --install >/dev/null 2>&1 || true
    die 'Git comes with Apple'"'"'s Command Line Tools. A window should have opened to install them: finish that, then run this script again.'
  fi
fi

# --- Clone or update the repository ------------------------------------------------------------

checkout_pr() {
  git -C "$DIR" fetch origin "pull/$PR/head"
  git -C "$DIR" checkout -B "pr-$PR" FETCH_HEAD
}

if [ -d "$DIR/.git" ]; then
  say "Updating the checkout in $DIR"
  if [ -n "$(git -C "$DIR" status --porcelain --untracked-files=no)" ]; then
    die "$DIR has changes that aren't committed. Commit or stash them, then run this again."
  fi
  git -C "$DIR" fetch origin
  if [ -n "$PR" ]; then
    checkout_pr
  else
    if [ -z "$BRANCH" ]; then
      BRANCH=$(git -C "$DIR" rev-parse --abbrev-ref HEAD)
      [ "$BRANCH" != HEAD ] || die "$DIR isn't on a branch. Name one with --branch."
    fi
    git -C "$DIR" checkout "$BRANCH"
    if git -C "$DIR" rev-parse --verify --quiet "origin/$BRANCH" >/dev/null; then
      git -C "$DIR" merge --ff-only "origin/$BRANCH" ||
        die "The $BRANCH branch in $DIR has gone a different way from origin/$BRANCH. Sort it out with git, then run this again."
    else
      note "There's no origin/$BRANCH (a pull request or local branch), so it stays as it is."
    fi
  fi
elif [ -e "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
  die "$DIR already exists and isn't a Git checkout. Choose another place with --dir."
else
  say "Cloning $REPO_URL into $DIR"
  mkdir -p "$(dirname "$DIR")"
  if [ -n "$BRANCH" ]; then
    git clone --branch "$BRANCH" "$REPO_URL" "$DIR"
  else
    git clone "$REPO_URL" "$DIR"
  fi
  [ -z "$PR" ] || checkout_pr
fi
note "On $(git -C "$DIR" rev-parse --abbrev-ref HEAD) at $(git -C "$DIR" log -1 --format='%h %s')"

# --- Node.js -----------------------------------------------------------------------------------

if [ -z "$NODE_VERSION" ]; then
  [ -f "$DIR/.node-version" ] || die "$DIR has no .node-version. Name a version with --node-version."
  NODE_VERSION=$(tr -d ' \r\n' <"$DIR/.node-version")
  NODE_VERSION=${NODE_VERSION#v}
fi
case "$NODE_VERSION" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) die "Node.js version '$NODE_VERSION' should look like 26.14.0." ;;
esac

sha256_of() {
  if have sha256sum; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

NODE_NAME="node-v$NODE_VERSION-$NODE_OS-$NODE_ARCH"
NODE_DIR="$NODE_HOME/$NODE_NAME"

say "Checking for Node.js $NODE_VERSION"
if [ -x "$NODE_DIR/bin/node" ]; then
  note "Already downloaded in $NODE_DIR"
else
  note "Downloading $NODE_NAME from nodejs.org"
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT
  curl -fsSL -o "$TMP/$NODE_NAME.tar.xz" "$NODE_DIST/v$NODE_VERSION/$NODE_NAME.tar.xz" ||
    die "Couldn't download Node.js $NODE_VERSION for $NODE_OS-$NODE_ARCH."
  curl -fsSL -o "$TMP/SHASUMS256.txt" "$NODE_DIST/v$NODE_VERSION/SHASUMS256.txt" ||
    die "Couldn't download Node.js's checksums."
  want=$(awk -v f="$NODE_NAME.tar.xz" '$2 == f { print $1 }' "$TMP/SHASUMS256.txt")
  got=$(sha256_of "$TMP/$NODE_NAME.tar.xz")
  [ -n "$want" ] && [ "$want" = "$got" ] || die 'The Node.js download failed its checksum. Run this again.'
  note 'Checksum OK'
  mkdir -p "$NODE_HOME"
  tar -xJf "$TMP/$NODE_NAME.tar.xz" -C "$TMP"
  rm -rf "$NODE_DIR"
  mv "$TMP/$NODE_NAME" "$NODE_DIR"
fi

# Link node, npm and npx into ~/.local/bin, replacing links to an older version from this script.
mkdir -p "$BIN_DIR"
for tool in node npm npx corepack; do
  if [ -e "$NODE_DIR/bin/$tool" ]; then
    ln -sf "$NODE_DIR/bin/$tool" "$BIN_DIR/$tool"
  fi
done
note "Linked node, npm and npx into $BIN_DIR"

# Put ~/.local/bin first on PATH in new shells. Pi OS and Debian add it only if the folder existed
# at login, and macOS never does.
# shellcheck disable=SC2016 # $HOME and $PATH expand in the shell that reads the file.
PATH_LINE='export PATH="$HOME/.local/bin:$PATH" # added by axtime-rm scripts/dev-setup.sh'
add_path_line() {
  if [ ! -f "$1" ] || ! grep -q 'axtime-rm scripts/dev-setup.sh' "$1"; then
    printf '\n%s\n' "$PATH_LINE" >>"$1"
    note "Added $BIN_DIR to PATH in $1"
  fi
}
if [ "$NODE_OS" = darwin ]; then
  add_path_line "$HOME/.zprofile"
  [ ! -f "$HOME/.bash_profile" ] || add_path_line "$HOME/.bash_profile"
else
  add_path_line "$HOME/.profile"
  [ ! -f "$HOME/.bashrc" ] || add_path_line "$HOME/.bashrc"
  [ ! -f "$HOME/.zshrc" ] || add_path_line "$HOME/.zshrc"
fi
export PATH="$BIN_DIR:$PATH"
hash -r 2>/dev/null || true
note "node $(node --version), npm $(npm --version)"

# --- Packages ----------------------------------------------------------------------------------

if [ "$RUN_NPM" -eq 1 ]; then
  say 'Installing packages (npm ci)'
  (cd "$DIR" && npm ci)
fi

# --- Done --------------------------------------------------------------------------------------

say 'Ready'
cat <<EOF
    Open a new terminal (or run: export PATH="\$HOME/.local/bin:\$PATH"), then:

      cd $DIR
      npm run dev        # API on :5181, web app with hot reload on :5180

    The dev web app answers only on this computer. To use it from a phone or laptop on the
    network (a Pi without a screen), build and start it instead:

      npm run build && npm start      # then open http://<this computer's address>:5181

    Switch branches later: run this script again with --branch or --pr (it runs npm ci too).
EOF
}

main "$@"
