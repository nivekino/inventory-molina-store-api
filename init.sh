#!/usr/bin/env bash
# init.sh — Wrapper bash del verificador del harness de inventory-molina-store-api (git-bash / CI).
# Equivale a `bun run harness:verify`. Úsalo: ./init.sh
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bun "$DIR/scripts/harness/verify.mjs"
