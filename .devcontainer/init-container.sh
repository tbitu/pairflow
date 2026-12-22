#!/usr/bin/env bash
set -euo pipefail

echo "=========================================================="
echo "Initializing Pairflow Devcontainer Environment at Runtime"
echo "=========================================================="

USER_HOME="${HOME:-/home/vscode}"

# 0. Ensure bubble worktree root and persistent volumes are writable
if [ "$(id -u)" -eq 0 ]; then
    mkdir -p /workspaces/.pairflow-worktrees /workspaces
    chmod -R a+rwX /workspaces/.pairflow-worktrees 2>/dev/null || true
    # For backward compatibility if repo is mounted at /workspace:
    if [ ! -L /.pairflow-worktrees ]; then
        if [ ! -d /.pairflow-worktrees ] || [ -z "$(ls -A /.pairflow-worktrees 2>/dev/null)" ]; then
            rm -rf /.pairflow-worktrees 2>/dev/null || true
            ln -sfn /workspaces/.pairflow-worktrees /.pairflow-worktrees 2>/dev/null || true
        fi
    fi
    [ -d /.pairflow-worktrees ] && chmod -R a+rwX /.pairflow-worktrees 2>/dev/null || true

    # In Rootless Docker or when running as root, link /root state to the persistent volumes under /home/vscode
    mkdir -p /home/vscode/.dsh /home/vscode/.gemini /home/vscode/.npm /home/vscode/.local/share/pnpm /home/vscode/.npm-global
    chmod -R a+rwx /home/vscode 2>/dev/null || true

    mkdir -p /root/.config /root/.local/share
    [ -L /root/.dsh ] || ln -sfn /home/vscode/.dsh /root/.dsh
    [ -L /root/.gemini ] || ln -sfn /home/vscode/.gemini /root/.gemini
    [ -L /root/.local/share/pnpm ] || ln -sfn /home/vscode/.local/share/pnpm /root/.local/share/pnpm
    [ -L /root/.npm ] || ln -sfn /home/vscode/.npm /root/.npm
    [ -L /root/.npm-global ] || ln -sfn /home/vscode/.npm-global /root/.npm-global
elif command -v sudo >/dev/null 2>&1; then
    sudo mkdir -p /workspaces/.pairflow-worktrees /workspaces 2>/dev/null || true
    sudo chmod -R a+rwX /workspaces/.pairflow-worktrees 2>/dev/null || sudo chown -R vscode:vscode /workspaces/.pairflow-worktrees 2>/dev/null || true
    if [ ! -L /.pairflow-worktrees ]; then
        if [ ! -d /.pairflow-worktrees ] || [ -z "$(sudo ls -A /.pairflow-worktrees 2>/dev/null)" ]; then
            sudo rm -rf /.pairflow-worktrees 2>/dev/null || true
            sudo ln -sfn /workspaces/.pairflow-worktrees /.pairflow-worktrees 2>/dev/null || true
        fi
    fi
    [ -d /.pairflow-worktrees ] && (sudo chmod -R a+rwX /.pairflow-worktrees 2>/dev/null || true)
fi

# Ensure workspace and worktree directories are fully writable by current user
for ws_dir in "/workspaces" "/workspace"; do
    if [ -d "$ws_dir" ]; then
        if [ ! -w "$ws_dir" ] || find "$ws_dir" -maxdepth 2 ! -writable 2>/dev/null | grep -q .; then
            echo "⚠️  $ws_dir contains files not writable by current user ($(id -un)). Granting write permissions..."
            if [ "$(id -u)" -eq 0 ]; then
                chmod -R u+rwX,g+rwX,o+rwX "$ws_dir" 2>/dev/null || true
            elif command -v sudo >/dev/null 2>&1; then
                sudo chmod -R u+rwX,g+rwX,o+rwX "$ws_dir" 2>/dev/null || true
            fi
        fi
    fi
done

# Ensure system /tmp is fully open for scratch work (e.g. Reasonix base-check folders)
chmod 1777 /tmp 2>/dev/null || true

# 1. Verify Pairflow CLI and Developer Tooling availability
echo "[1/4] Checking Pairflow CLI and TypeScript tooling..."
if ! command -v pairflow >/dev/null 2>&1 && [ ! -x "${USER_HOME}/.npm-global/bin/pairflow" ]; then
    echo "ERROR: Pairflow CLI is not installed in the devcontainer image." >&2
    exit 1
fi
echo "✓ Pairflow CLI is ready: $(command -v pairflow || echo "${USER_HOME}/.npm-global/bin/pairflow")"

if ! command -v tsc >/dev/null 2>&1 || ! command -v tsx >/dev/null 2>&1; then
    echo "Installing missing global TypeScript tooling (typescript, tsx)..."
    npm install -g typescript tsx 2>/dev/null || true
fi
if command -v tsc >/dev/null 2>&1; then
    echo "✓ TypeScript compiler ready: $(command -v tsc)"
fi

# Ensure clipboard utilities (wl-clipboard, xclip) are available
if ! command -v wl-copy >/dev/null 2>&1 && ! command -v xclip >/dev/null 2>&1; then
    if [ "$(id -u)" -eq 0 ]; then
        apt-get update -y && apt-get install -y --no-install-recommends wl-clipboard xclip && rm -rf /var/lib/apt/lists/* 2>/dev/null || true
    elif command -v sudo >/dev/null 2>&1; then
        sudo apt-get update -y && sudo apt-get install -y --no-install-recommends wl-clipboard xclip && sudo rm -rf /var/lib/apt/lists/* 2>/dev/null || true
    fi
fi
if command -v wl-copy >/dev/null 2>&1 || command -v xclip >/dev/null 2>&1; then
    echo "✓ Clipboard tooling ready: $(command -v wl-copy || command -v xclip)"
fi

# Ensure Antigravity CLI (agy) is available
if ! command -v agy >/dev/null 2>&1; then
    echo "Installing missing Antigravity CLI (agy)..."
    if [ "$(id -u)" -eq 0 ]; then
        curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir /usr/local/bin 2>/dev/null || true
    elif command -v sudo >/dev/null 2>&1; then
        curl -fsSL https://antigravity.google/cli/install.sh | sudo bash -s -- --dir /usr/local/bin 2>/dev/null || true
    else
        curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir "${USER_HOME}/.local/bin" 2>/dev/null || true
    fi
fi
if command -v agy >/dev/null 2>&1; then
    echo "✓ Antigravity CLI ready: $(command -v agy)"
fi

# Ensure pnpm handles cross-volume links gracefully inside containers
pnpm config set package-import-method copy 2>/dev/null || true

# 2. Setup DeepSeek Harness (dsh) Persistent State & API Keys
echo "[2/3] Initializing DeepSeek Harness (dsh) configuration and credentials..."
mkdir -p "${USER_HOME}/.dsh" "${USER_HOME}/.gemini"
DSH_ENV="${USER_HOME}/.dsh/.env"
touch "${DSH_ENV}"
chmod 666 "${DSH_ENV}"

# Forward host API keys into ~/.dsh/.env if provided and not yet present
if [ -n "${DEEPSEEK_API_KEY:-}" ] && ! grep -q "^DEEPSEEK_API_KEY=" "${DSH_ENV}"; then
    echo "DEEPSEEK_API_KEY=${DEEPSEEK_API_KEY}" >> "${DSH_ENV}"
    echo "✓ Populated DEEPSEEK_API_KEY into ${DSH_ENV}"
fi

if [ -n "${OPENAI_API_KEY:-}" ] && ! grep -q "^OPENAI_API_KEY=" "${DSH_ENV}"; then
    echo "OPENAI_API_KEY=${OPENAI_API_KEY}" >> "${DSH_ENV}"
    echo "✓ Populated OPENAI_API_KEY into ${DSH_ENV}"
fi

if ! grep -q "^LMSTUDIO_API_KEY=" "${DSH_ENV}"; then
    echo "LMSTUDIO_API_KEY=${LMSTUDIO_API_KEY:-lm-studio}" >> "${DSH_ENV}"
fi

chmod -R a+rwX "${USER_HOME}/.dsh" /home/vscode/.dsh "${USER_HOME}/.gemini" /home/vscode/.gemini 2>/dev/null || true

# 3. Ensure Pairflow Agent Skills (dsh, Claude, Gemini, etc.)
echo "[3/3] Ensuring Pairflow agent skills are present in agent global roots..."
if [ ! -d "${USER_HOME}/.dsh/skills/UsePairflow" ]; then
    pairflow skills install --skills all --target-dir .dsh --link-other --force
fi

if [ -d "${USER_HOME}/.dsh/skills" ]; then
    echo "✓ Pairflow skills ready at ${USER_HOME}/.dsh/skills"
else
    echo "ERROR: Pairflow skills missing at ${USER_HOME}/.dsh/skills after installation." >&2
    exit 1
fi

echo "=========================================================="
echo "Pairflow Devcontainer Runtime Initialization Complete"
echo "=========================================================="
