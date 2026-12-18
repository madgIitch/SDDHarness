#!/usr/bin/env bash
# Compatibilidad con la versión bash del SDD Harness: ahora se instala y actualiza con npx.
#   bash init.sh            → upgrade (seguro también en repos nuevos o ya actualizados)
#   bash init.sh doctor     → diagnóstico
# Fija una versión con SDDHARNESS_REF (rama o tag), p. ej. SDDHARNESS_REF=v2.0.0 bash init.sh
set -euo pipefail
cmd="${1:-upgrade}"
[ "$cmd" = "--force" ] && cmd="upgrade"
command -v node >/dev/null 2>&1 || { echo "❌ node no está en el PATH." >&2; exit 1; }
exec npx -y "github:madgIitch/SDDHarness#${SDDHARNESS_REF:-main}" "$cmd"
