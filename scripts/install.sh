#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

os="$(uname -s)"
hint() {
  case "$1" in
    node) [ "$os" = "Darwin" ] && echo "Install Node.js: brew install node" || echo "Install Node.js: sudo apt install -y nodejs" ;;
    pnpm) echo "Install pnpm: npm i -g pnpm" ;;
    git) [ "$os" = "Darwin" ] && echo "Install git: brew install git" || echo "Install git: sudo apt install -y git" ;;
    tmux) [ "$os" = "Darwin" ] && echo "Install tmux: brew install tmux" || echo "Install tmux: sudo apt install -y tmux" ;;
  esac
}
need() {
  command -v "$1" >/dev/null 2>&1 && return 0
  echo "Missing required command: $1" >&2
  echo "$(hint "$1")" >&2
  exit 1
}

need node
need pnpm
need git
need tmux

node_major="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [ "$node_major" -lt 22 ]; then
  echo "Node.js >= 22 is required (found $(node -v))." >&2
  exit 1
fi

echo "Installing dependencies..."
pnpm install --frozen-lockfile

echo "Building Pairflow..."
pnpm build

cli_entrypoint="$ROOT_DIR/dist/cli/index.js"
if [ ! -f "$cli_entrypoint" ]; then
  echo "CLI entrypoint missing after build; forcing clean TypeScript rebuild..."
  rm -f "$ROOT_DIR/.pairflow/build.tsbuildinfo"
  pnpm exec tsc -p tsconfig.build.json
fi

if [ ! -f "$cli_entrypoint" ]; then
  echo "Build failed: missing CLI entrypoint at $cli_entrypoint" >&2
  exit 1
fi

echo "Linking pairflow globally..."
caller_path="$PATH"
pnpm_bin_dir=""
if pnpm_bin_dir="$(pnpm bin --global 2>/dev/null)" && [ -n "$pnpm_bin_dir" ]; then
  pnpm link --global
else
  echo "Setting up pnpm global bin directory..."
  SHELL="${SHELL:-/bin/bash}" pnpm setup >/dev/null 2>&1 || true
  case "$os" in
    Darwin) default_pnpm_home="$HOME/Library/pnpm" ;;
    MINGW*|MSYS*|CYGWIN*) default_pnpm_home="${LOCALAPPDATA:-$HOME/AppData/Local}/pnpm" ;;
    *) default_pnpm_home="${XDG_DATA_HOME:-$HOME/.local/share}/pnpm" ;;
  esac
  export PNPM_HOME="${PNPM_HOME:-$default_pnpm_home}"
  case ":$PATH:" in
    *":$PNPM_HOME:"*) ;;
    *) export PATH="$PNPM_HOME:$PATH" ;;
  esac
  pnpm_bin_dir="$PNPM_HOME"
  pnpm link --global
fi

case ":$caller_path:" in
  *":$pnpm_bin_dir:"*)
    if ! PATH="$caller_path" command -v pairflow >/dev/null 2>&1; then
      echo "Warning: pairflow is not on PATH after global link." >&2
      echo "Add pnpm global bin to PATH: export PATH=\"$pnpm_bin_dir:\$PATH\"" >&2
    fi
    ;;
  *)
    echo "Note: pairflow was linked to $pnpm_bin_dir, which is not on your current shell PATH." >&2
    echo "Reload your shell or run: export PATH=\"$pnpm_bin_dir:\$PATH\"" >&2
    ;;
esac

echo "Initializing runtime directories..."
mkdir -p "$ROOT_DIR"/.pairflow/{bubbles,locks,runtime}
[ -f "$ROOT_DIR/.pairflow/sessions.json" ] || printf '[]\n' > "$ROOT_DIR/.pairflow/sessions.json"

echo "Running smoke test..."
if command -v pairflow >/dev/null 2>&1; then
  if ! pairflow bubble list --repo "$ROOT_DIR" --json >/dev/null; then
    echo "Smoke test failed: pairflow bubble list --repo \"$ROOT_DIR\" --json" >&2
    exit 1
  fi
else
  if ! node "$cli_entrypoint" bubble list --repo "$ROOT_DIR" --json >/dev/null; then
    echo "Smoke test failed: node $cli_entrypoint bubble list --repo \"$ROOT_DIR\" --json" >&2
    exit 1
  fi
fi

cat <<'MSG'
Install complete.
Next steps:
  1) pairflow bubble list --repo . --json
  2) pairflow bubble create --id demo --repo . --base main --review-artifact-type code --task "Your task"
  3) pairflow bubble start --id demo --repo .
  4) pnpm hooks:install   # optional: enforce local CI before push
MSG
