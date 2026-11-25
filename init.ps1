# init.ps1 — Wrapper PowerShell del verificador del harness de inventory-molina-store-api.
# Equivale a `bun run harness:verify`. Úsalo desde PowerShell: .\init.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
bun (Join-Path $root "scripts\harness\verify.mjs")
exit $LASTEXITCODE
