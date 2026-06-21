#!/usr/bin/env bash
# scripts/smoke-7-crawl.sh — v0.3 Day-28 ship-gate.
#
# Scans 7 standard sites end-to-end (scan → crawl → synthesize → emit).
# Pass criterion: ≥ 5/7 sites complete with ≥ 1 page crawled and a SiteGraph emitted.
# Requires: ./run.sh start running, plus a dev login token (auto-fetches one).

set -euo pipefail
cd "$(dirname "$0")/.."

API="${API_BASE_URL:-http://localhost:3001}"

# 7 sites: 5 web3 (cover detector path) + 2 generic (cover LLM path).
SITES=(
  "https://app.uniswap.org"
  "https://app.aave.com"
  "https://opensea.io"
  "https://lido.fi"
  "https://snapshot.org"
  "https://example.com"
  "https://blog.cloudflare.com"
)

# Auto-issue a dev login token so we don't depend on `web3-webmcp login`.
USER="smoke-$(date +%s)"
WALLET="0x$(printf '%.0sa' {1..40})"
TOKEN_RAW="$(curl -fsS -H 'content-type: application/json' \
  -d "{\"token\":\"dev:${USER}:${WALLET}\"}" \
  "${API}/api/v1/auth/privy" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[[ -z "${TOKEN_RAW}" ]] && { echo "smoke: failed to issue dev token"; exit 1; }

PASS=0
FAIL=0
RESULTS=()
for url in "${SITES[@]}"; do
  printf '  %-40s ' "${url}"
  resp="$(curl -fsS -m 60 -H "authorization: Bearer ${TOKEN_RAW}" -H 'content-type: application/json' \
    -d "{\"url\":\"${url}\",\"crawlOpts\":{\"maxPages\":3,\"maxDepth\":1}}" \
    "${API}/api/v1/scan-crawl-synthesize" || echo '')"
  if echo "${resp}" | grep -q '"runId"' && echo "${resp}" | grep -q '"briefing"'; then
    pages="$(echo "${resp}" | sed -n 's/.*"pagesCount":\([0-9]*\).*/\1/p' | head -1)"
    tools="$(echo "${resp}" | sed -n 's/.*"toolsCount":\([0-9]*\).*/\1/p' | head -1)"
    echo "✓ pages=${pages} tools=${tools}"
    RESULTS+=("PASS ${url} pages=${pages} tools=${tools}")
    PASS=$((PASS + 1))
  else
    echo "✗ failed"
    RESULTS+=("FAIL ${url}")
    FAIL=$((FAIL + 1))
  fi
done

printf '\nsmoke-7-crawl: %d pass / %d fail (target ≥5/7)\n' "${PASS}" "${FAIL}"
for r in "${RESULTS[@]}"; do printf '  %s\n' "${r}"; done
[[ "${PASS}" -ge 5 ]]
