#!/usr/bin/env bash
# scripts/smoke-7-sites.sh — Day-7 ship-gate per the WebMCP Generator v0.2 PRD.
#
# Pipeline: scan + analyze + emit-bundle against 7 standard sites. Asserts >=5/7 succeed.
# A "success" = scanner returns non-empty primitives array (web3 detectors OR LLM analyze).
# When LLM_PROVIDER is unset, this only counts web3 detection success — sites without web3
# tools will count as "0 tools detected" but the pipeline still runs end-to-end.
#
# Exit 0 if >=5/7 pass, exit 1 otherwise.

set -euo pipefail
cd "$(dirname "$0")/.."

SITES=(
  "https://app.uniswap.org"            # web3 dApp — DeFi (Uniswap V2/V3 router addresses)
  "https://app.aave.com"               # web3 dApp — lending (Aave V3 pool address)
  "https://opensea.io/collection/azuki"  # NFT marketplace (Seaport address in bundle)
  "https://stake.lido.fi"              # web3 dApp — staking (stETH address)
  "https://example.com"                # static HTML — sanity (should detect 0)
  "https://en.wikipedia.org/wiki/Model_Context_Protocol"  # JSON-LD heavy (LLM target)
  "https://news.ycombinator.com"       # form-heavy classic HTML (LLM target)
)

pass=0
fail=0
total=${#SITES[@]}

echo ""
echo "==> WebMCP v0.2 smoke (7 sites, >=5 must pass)"
echo "    LLM_PROVIDER=${LLM_PROVIDER:-unset (web3-only fallback)}"
echo ""

for site in "${SITES[@]}"; do
  printf "  → %-60s " "$site"
  start=$(date +%s)
  if out=$(npm --silent --workspace packages/scanner run scan -- "$site" 2>/dev/null); then
    detected=$(echo "$out" | node -e "
      let s = ''; process.stdin.on('data', c => s += c); process.stdin.on('end', () => {
        try {
          const j = JSON.parse(s);
          const w = (j.primitives ?? []).filter(p => p.detected).length;
          const g = (j.genericTools ?? []).length;
          process.stdout.write(String(w + g));
        } catch { process.stdout.write('0'); }
      });" 2>/dev/null || echo "0")
    elapsed=$(( $(date +%s) - start ))
    if [ "${detected:-0}" -gt 0 ]; then
      printf "✓ %s tools, %ss\n" "$detected" "$elapsed"
      pass=$((pass + 1))
    else
      printf "○ 0 tools, %ss\n" "$elapsed"
      fail=$((fail + 1))
    fi
  else
    printf "✗ scan failed\n"
    fail=$((fail + 1))
  fi
done

echo ""
echo "==> $pass/$total passed (>= 5/$total required for ship-gate)"
echo ""

[ "$pass" -ge 5 ] && exit 0 || exit 1
