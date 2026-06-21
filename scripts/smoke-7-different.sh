#!/usr/bin/env bash
# scripts/smoke-7-different.sh — v0.2.5 binding ship-gate.
#
# Hits 7 publicly-crawlable sites and asserts ALL THREE conditions:
#   A1 every site returns successfully (response includes primitives[]).
#   A2 every site has ≥2 unique DomFeatures fields populated:
#        - title non-empty AND
#        - ≥1 of forms.length / buttons.length / links.length / tables.length > 0
#   A3 no two sites have byte-identical genericTools arrays
#        (JSON.stringify diff across the 7 outputs; require 7 unique strings).
#
# Sites are curated to avoid Cloudflare-protected SPAs (Tiger T4 mitigation).
# Exit 0 only when all 3 assertions pass for all 7 sites.
#
# Requires: ./run.sh start running (auto-issues a smoke dev token).

set -euo pipefail
cd "$(dirname "$0")/.."

API="${API_BASE_URL:-http://localhost:3001}"

SITES=(
  "https://news.ycombinator.com"
  "https://en.wikipedia.org/wiki/Model_Context_Protocol"
  "https://developer.mozilla.org/en-US/docs/Web/HTML"
  "https://github.com"
  "https://stackoverflow.com/questions"
  "https://example.com"
  "https://old.reddit.com/r/programming"
)

# Auto-issue dev token (matches the pattern from smoke-7-crawl.sh).
USER="smoke-different-$(date +%s)"
WALLET="0x$(printf '%.0sa' {1..40})"
TOKEN="$(curl -fsS -H 'content-type: application/json' \
  -d "{\"token\":\"dev:${USER}:${WALLET}\"}" \
  "${API}/api/v1/auth/privy" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[[ -z "${TOKEN}" ]] && { echo "smoke-7-different: failed to issue dev token"; exit 1; }

PASS_A1=0
PASS_A2=0
TOOLS_HASHES=()
RESULTS=()

echo
echo "==> WebMCP v0.2.5 smoke-7-different (3 assertions, 7 sites)"
echo "    LLM_PROVIDER=${LLM_PROVIDER:-unset (deterministic fallback)}"
echo

for url in "${SITES[@]}"; do
  printf "  → %-60s " "${url}"
  resp="$(curl -fsS -m 30 -H "authorization: Bearer ${TOKEN}" -H 'content-type: application/json' \
    -d "{\"url\":\"${url}\"}" \
    "${API}/api/v1/scan" 2>/dev/null || echo '')"

  # A1 — site returned + has primitives array
  if ! echo "${resp}" | grep -q '"primitives"'; then
    echo "✗ A1 fail (no response)"
    RESULTS+=("FAIL ${url} :: A1")
    continue
  fi
  PASS_A1=$((PASS_A1 + 1))

  # Parse + assert A2 + collect genericTools hash for A3
  read -r a2_pass title forms buttons links tables tools_hash <<EOF
$(echo "${resp}" | node -e "
let s=''; process.stdin.on('data',c=>s+=c); process.stdin.on('end',()=>{
  try {
    const j = JSON.parse(s);
    const dom = j.domFeatures || {};
    const title = (dom.title || '').trim();
    const F = (dom.forms || []).length;
    const B = (dom.buttons || []).length;
    const L = (dom.links || []).length;
    const T = (dom.tables || []).length;
    const a2 = (title.length > 0) && (F + B + L + T > 0) ? 'pass' : 'fail';
    const tools = JSON.stringify((j.genericTools || []).map(t => t.name).sort());
    const crypto = require('node:crypto');
    const hash = crypto.createHash('sha1').update(tools).digest('hex').slice(0,16);
    process.stdout.write([a2, title.slice(0,12) || '(none)', F, B, L, T, hash].join(' '));
  } catch(e) { process.stdout.write('fail (none) 0 0 0 0 0000000000000000'); }
});
")
EOF

  if [[ "${a2_pass}" == "pass" ]]; then
    PASS_A2=$((PASS_A2 + 1))
    printf "✓ A1+A2 (title=%s f=%s b=%s l=%s t=%s tools=%s)\n" \
      "${title}" "${forms}" "${buttons}" "${links}" "${tables}" "${tools_hash}"
    TOOLS_HASHES+=("${tools_hash}")
    RESULTS+=("PASS ${url} :: title=${title} f=${forms} b=${buttons} l=${links} t=${tables} tools=${tools_hash}")
  else
    printf "✗ A2 fail (title=%s f=%s b=%s l=%s t=%s)\n" "${title}" "${forms}" "${buttons}" "${links}" "${tables}"
    RESULTS+=("FAIL ${url} :: A2")
  fi
done

# A3 — across the sites that passed A1+A2, no two have identical genericTools array
A3_PASS="pass"
A3_DUPS=""
if [[ "${#TOOLS_HASHES[@]}" -gt 1 ]]; then
  unique="$(printf '%s\n' "${TOOLS_HASHES[@]}" | sort -u | wc -l | tr -d ' ')"
  total="${#TOOLS_HASHES[@]}"
  if [[ "${unique}" -lt "${total}" ]]; then
    A3_PASS="fail"
    A3_DUPS="$(printf '%s\n' "${TOOLS_HASHES[@]}" | sort | uniq -d | tr '\n' ',' | sed 's/,$//')"
  fi
fi

echo
echo "==> Results"
for r in "${RESULTS[@]}"; do echo "    ${r}"; done
echo
printf "    A1 (site returned)        : %d/7\n" "${PASS_A1}"
printf "    A2 (DomFeatures populated) : %d/7\n" "${PASS_A2}"
printf "    A3 (genericTools unique)   : %s%s\n" "${A3_PASS}" "${A3_DUPS:+ (dups: ${A3_DUPS})}"
echo

if [[ "${PASS_A1}" -eq 7 && "${PASS_A2}" -eq 7 && "${A3_PASS}" == "pass" ]]; then
  echo "==> SHIP-GATE PASS (3/3 assertions on 7/7 sites)"
  exit 0
fi

echo "==> SHIP-GATE FAIL"
exit 1
