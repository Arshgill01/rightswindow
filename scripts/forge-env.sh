#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
NVM_DIR="${NVM_DIR:-$HOME/.nvm}"

select_node_dir() {
  local desired=""
  if [ -f "$REPO_ROOT/.nvmrc" ]; then
    desired="$(tr -d '[:space:]' < "$REPO_ROOT/.nvmrc")"
    desired="${desired#v}"
  fi

  # 1. Exact version from .nvmrc under NVM_DIR
  if [ -n "$desired" ] && [ -x "$NVM_DIR/versions/node/v$desired/bin/node" ]; then
    printf '%s\n' "$NVM_DIR/versions/node/v$desired/bin"
    return 0
  fi

  # 2. Highest matching major (24.x or 22.x) under NVM_DIR
  if [ -d "$NVM_DIR/versions/node" ]; then
    local candidate=""
    for major in 24 22; do
      candidate="$(ls -1d "$NVM_DIR/versions/node/v${major}."* 2>/dev/null | sort -V | tail -n 1 || true)"
      if [ -n "$candidate" ] && [ -x "$candidate/bin/node" ]; then
        printf '%s\n' "$candidate/bin"
        return 0
      fi
    done
  fi

  # 3. Fallback to nvm.sh if installed
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    # shellcheck disable=SC1091
    source "$NVM_DIR/nvm.sh"
    if [ -n "$desired" ] && nvm use "$desired" >/dev/null 2>&1; then
      dirname "$(command -v node)"
      return 0
    fi
    if nvm use 24 >/dev/null 2>&1 || nvm use 22 >/dev/null 2>&1; then
      dirname "$(command -v node)"
      return 0
    fi
  fi

  return 1
}

if NODE_BIN_DIR="$(select_node_dir)"; then
  export PATH="$NODE_BIN_DIR:$PATH"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: node not found on PATH." >&2
  exit 1
fi

# Verify Node satisfies @forge/cli engine range: ^22.23.4 || ^24.22.1 || >=26.12.1
node -e '
const [maj, min, pat] = process.versions.node.split(".").map(Number);
const ok =
  (maj === 22 && (min > 23 || (min === 23 && pat >= 4))) ||
  (maj === 24 && (min > 22 || (min === 22 && pat >= 1))) ||
  (maj === 26 && (min > 12 || (min === 12 && pat >= 1))) ||
  maj > 26;
if (!ok) {
  console.error(
    `Error: Unsupported Node ${process.version} for @forge/cli. Required: ^22.23.4 || ^24.22.1 || >=26.12.1 (see .nvmrc).`
  );
  process.exit(1);
}
'

if ! command -v forge >/dev/null 2>&1; then
  echo "Error: @forge/cli not found on PATH for Node $(node -v)." >&2
  echo "Install under Node 24 LTS: nvm use && npm install -g @forge/cli@latest" >&2
  exit 1
fi

case "${1:-}" in
  --which)
    command -v forge
    exit 0
    ;;
  ""|--check)
    echo "node:  $(node -v) ($(command -v node))"
    echo "forge: $(forge --version) ($(command -v forge))"
    exit 0
    ;;
esac

exec forge "$@"
