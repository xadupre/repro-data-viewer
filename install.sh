#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd -- "$ROOT"

if ! command -v npm > /dev/null 2>&1; then
    printf '%s\n' 'npm was not found. Install Node.js 22.13+ in the 22.x series or Node.js 24+, and npm first.' >&2
    exit 1
fi

npm ci
npm run compile
npm run package

if command -v code > /dev/null 2>&1; then
    code --install-extension "$ROOT/reprodataviewer-0.1.0.vsix" --force
    installed_extensions="$(code --list-extensions)"
    if grep -Fxiq 'xadupre.reproducible-data-viewer' <<< "$installed_extensions"; then
        code --uninstall-extension 'xadupre.reproducible-data-viewer'
    fi
else
    printf '%s\n' \
        'Extension packaged as reprodataviewer-0.1.0.vsix.' \
        'Install it with: code --install-extension reprodataviewer-0.1.0.vsix'
fi
