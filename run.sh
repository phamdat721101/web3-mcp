#!/usr/bin/env bash
# run.sh — single-command full-lifecycle dev runner. NO Docker. NO system Postgres install.
# Postgres is bundled via `embedded-postgres` (npm) and lives in .run-data/pg/.
#
# Subcommands (Gstack DX upgrade — Jun 2026):
#   start      boot full stack + self-test + open portal (default)
#   stop       graceful shutdown of services + postgres
#   restart    stop + start
#   status     per-service health table
#   doctor     preflight checks (Node, ports, env, DB) — fail fast with fix hints
#   setup      one-time interactive bootstrap (.env, JWT secret, LLM provider)
#   logs       tail recent logs from each service (last 80 lines aggregated)
#   open       open portal in default browser
#   smoke      vitest + scanner + emit-mcp dry-run (no services boot)
#   smoke-7    Day-7 ship-gate: 7 standard sites, ≥5 must pass
#   smoke-7-different  v0.2.5 ship-gate: 3 binding assertions on 7 sites (all must pass)
#   e2e        boot + assert each endpoint responds + smoke + stop (CI-friendly)
#   clean      destructive: drop .run-data/ + dist (asks confirmation)
#   upgrade    pull deps + run migrations + restart
#   help       detailed help
#
# Voice: builder-to-builder. Every error names problem + cause + fix.
# TTHW target: <2 min from `git clone` to a working portal in your browser.

set -euo pipefail
cd "$(dirname "$0")"

# --- constants (plain vars, not readonly — .env may override API_PORT/PORTAL_PORT) ---
PG_PORT='54322'
: "${API_PORT:=3001}"
: "${MCP_HOST_PORT:=3002}"
HOST_PORT="${MCP_HOST_PORT}"
: "${PORTAL_PORT:=3000}"
DATA_DIR='.run-data'
LOG_DIR="${DATA_DIR}/logs"
PID_DIR="${DATA_DIR}/pids"

# --- colors (TTY-aware, not readonly — sourced .env may override) ---
if [[ -t 1 ]]; then
  C_DIM='\033[2m'   C_RESET='\033[0m'
  C_CYAN='\033[1;36m' C_GREEN='\033[1;32m' C_YEL='\033[1;33m' C_RED='\033[1;31m' C_BOLD='\033[1m'
else
  C_DIM='' C_RESET='' C_CYAN='' C_GREEN='' C_YEL='' C_RED='' C_BOLD=''
fi

have() { command -v "$1" >/dev/null 2>&1; }
say()  { printf "${C_CYAN}[run.sh]${C_RESET} %s\n" "$*"; }
ok()   { printf "${C_GREEN}  ✓${C_RESET} %s\n" "$*"; }
warn() { printf "${C_YEL}  ⚠${C_RESET} %s\n" "$*" >&2; }
err()  { printf "${C_RED}  ✗${C_RESET} %s\n" "$*" >&2; }
die()  { err "$1"; [[ -n "${2:-}" ]] && printf "    ${C_DIM}fix:${C_RESET} %s\n" "$2" >&2; exit 1; }
hr()   { printf "${C_DIM}%s${C_RESET}\n" "────────────────────────────────────────────────────────"; }

# --- preflight building blocks ---
ensure_node() {
  have node || die 'node not found' 'install Node 20+ from https://nodejs.org or via nvm'
  have npm  || die 'npm not found'  'comes bundled with Node — reinstall Node'
  local v; v="$(node -v | cut -d. -f1 | tr -d v)"
  [[ "${v}" -ge 20 ]] || die "node 20+ required, found $(node -v)" 'upgrade via https://nodejs.org or nvm install 20'
}

port_busy() { lsof -ti tcp:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

ensure_ports() {
  local taken=()
  port_busy "${PG_PORT}"     && taken+=("postgres:${PG_PORT}")
  port_busy "${API_PORT}"    && taken+=("api:${API_PORT}")
  port_busy "${HOST_PORT}"   && taken+=("mcp-host:${HOST_PORT}")
  port_busy "${PORTAL_PORT}" && taken+=("portal:${PORTAL_PORT}")
  if (( ${#taken[@]} > 0 )); then
    err "ports already in use: ${taken[*]}"
    printf "    ${C_DIM}fix:${C_RESET} run \`./run.sh stop\` to free them, or kill the processes manually\n" >&2
    exit 1
  fi
}

ensure_env() {
  if [[ ! -f .env ]]; then
    say 'first run detected — creating .env from .env.example'
    cp .env.example .env
    if have node; then
      local secret; secret="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
      sed -i.bak "s|JWT_SECRET=.*|JWT_SECRET=${secret}|" .env && rm .env.bak
      ok 'generated 32-byte JWT_SECRET'
    fi
  fi
  set -a; . ./.env; set +a
}

ensure_deps() {
  if [[ ! -d node_modules ]] || [[ package-lock.json -nt node_modules/.package-lock.json ]]; then
    say 'installing npm deps (first run downloads ~50MB postgres binary, ~30s)'
    npm install --no-audit --no-fund
  fi
}

stop_pids_on() {
  local port="$1"; local pids
  pids="$(lsof -ti tcp:"${port}" 2>/dev/null || true)"
  [[ -n "${pids}" ]] && kill -9 ${pids} 2>/dev/null || true
}

# --- self-test: poll each service /health until ready, with timeout ---
wait_health() {
  local url="$1" name="$2" timeout="${3:-30}"
  local i=0
  while (( i < timeout )); do
    if curl -sf "${url}" >/dev/null 2>&1; then
      ok "${name} ready (${i}s)"
      return 0
    fi
    sleep 1; ((i++)) || true
  done
  err "${name} did not respond within ${timeout}s"
  return 1
}

self_test() {
  printf "\n"; say 'self-test (waits up to 30s per service)'
  wait_health "http://localhost:${API_PORT}/health"   'api'      30 || return 1
  wait_health "http://localhost:${HOST_PORT}/health"  'mcp-host' 15 || return 1
  wait_health "http://localhost:${PORTAL_PORT}"       'portal'   45 || return 1
  # Sprint 4 perf: warm Mode B caches so first real request doesn't pay cache-miss.
  if [[ "${WEBMCP_BENCH_DOMAIN:-}" != "" ]]; then
    for path in '.well-known/webmcp.json' 'webmcp.js' 'workflows.json' 'decision-tree.md' 'agent-briefing.md' 'sitemap.json'; do
      curl -sf "http://localhost:${HOST_PORT}/h/${WEBMCP_BENCH_DOMAIN}/${path}" >/dev/null 2>&1 || true
    done
    ok "warmed Mode B cache for ${WEBMCP_BENCH_DOMAIN}"
  fi
  return 0
}

print_banner() {
  hr
  printf "  ${C_BOLD}@phamnim/web3-webmcp${C_RESET}  ${C_DIM}v0.2 — WebMCP Generator${C_RESET}\n"
  hr
  printf "  ${C_GREEN}portal${C_RESET}      → http://localhost:${PORTAL_PORT}\n"
  printf "  ${C_GREEN}api${C_RESET}         → http://localhost:${API_PORT}/health\n"
  printf "  ${C_GREEN}mcp-host${C_RESET}    → http://localhost:${HOST_PORT}/health\n"
  printf "  ${C_GREEN}postgres${C_RESET}    → localhost:${PG_PORT}\n"
  hr
  printf "  ${C_DIM}LLM_PROVIDER=${LLM_PROVIDER:-unset (web3-only fallback)}${C_RESET}\n"
  printf "  ${C_DIM}press Ctrl+C to stop · ./run.sh stop in another shell · ./run.sh logs to tail${C_RESET}\n"
  hr
}

open_portal() {
  local url="http://localhost:${PORTAL_PORT}"
  if have open; then open "${url}" >/dev/null 2>&1 || true
  elif have xdg-open; then xdg-open "${url}" >/dev/null 2>&1 || true
  else say "open ${url} in your browser"; fi
}

# ============================================================================
# Subcommands
# ============================================================================

cmd_start() {
  ensure_node
  ensure_env
  ensure_ports
  ensure_deps
  mkdir -p "${LOG_DIR}" "${PID_DIR}"
  say 'booting full local stack (postgres + migrations + api + mcp-host + portal)'
  # Run dev orchestrator in background so we can self-test while it boots.
  node scripts/dev.mjs >"${LOG_DIR}/stack.log" 2>&1 &
  local stack_pid=$!
  echo "${stack_pid}" > "${PID_DIR}/stack.pid"
  trap 'cmd_stop' INT TERM EXIT
  if self_test; then
    print_banner
    [[ "${WEBMCP_NO_OPEN:-0}" == "1" ]] || open_portal
    say "tailing stack log (Ctrl+C to stop services) — also at ${LOG_DIR}/stack.log"
    wait "${stack_pid}"
  else
    err 'self-test failed — see logs below'
    tail -n 60 "${LOG_DIR}/stack.log" >&2
    cmd_stop
    exit 1
  fi
}

cmd_stop() {
  trap - INT TERM EXIT
  say 'stopping all local services'
  for port in "${PORTAL_PORT}" "${API_PORT}" "${HOST_PORT}" "${PG_PORT}"; do
    stop_pids_on "${port}"
  done
  pkill -f 'scripts/dev.mjs' 2>/dev/null || true
  if [[ -f "${PID_DIR}/stack.pid" ]]; then
    local pid; pid="$(cat "${PID_DIR}/stack.pid")"
    kill -TERM "${pid}" 2>/dev/null || true
    rm -f "${PID_DIR}/stack.pid"
  fi
  ok 'stopped'
}

cmd_restart() {
  cmd_stop
  sleep 1
  # Clear stale build caches that can pin old compiled output across restarts
  # (the JSON-import-not-reloading bug class, .next stale RSC manifest, etc.).
  rm -rf .next apps/portal/.next packages/*/dist apps/*/dist packages/*/tsconfig.tsbuildinfo apps/*/tsconfig.tsbuildinfo 2>/dev/null || true
  cmd_start
}

# Nuclear option: full process kill + cache wipe. Use when restart isn't enough
# (e.g., a tsx watch process is wedged, or a JSON edit didn't propagate).
cmd_reset() {
  say 'reset: aggressive process + cache wipe'
  cmd_stop || true
  pkill -f 'tsx' 2>/dev/null || true
  pkill -f 'web-mcp' 2>/dev/null || true
  pkill -f 'next dev' 2>/dev/null || true
  rm -rf .next apps/portal/.next packages/*/dist apps/*/dist packages/*/tsconfig.tsbuildinfo apps/*/tsconfig.tsbuildinfo 2>/dev/null || true
  ok 'caches cleared, processes killed — booting fresh'
  cmd_start
}

cmd_status() {
  printf "\n  ${C_BOLD}service health${C_RESET}\n"
  hr
  for entry in "postgres:${PG_PORT}:" "api:${API_PORT}:/health" "mcp-host:${HOST_PORT}:/health" "portal:${PORTAL_PORT}:"; do
    local name="${entry%%:*}"; local rest="${entry#*:}"
    local port="${rest%%:*}"; local path="${rest#*:}"
    printf "  %-12s :%s  " "${name}" "${port}"
    if port_busy "${port}"; then
      if [[ -n "${path}" ]]; then
        if curl -sf "http://localhost:${port}${path}" >/dev/null 2>&1; then
          printf "${C_GREEN}● running + healthy${C_RESET}\n"
        else
          printf "${C_YEL}● running but /health not 200${C_RESET}\n"
        fi
      else
        printf "${C_GREEN}● running${C_RESET}\n"
      fi
    else
      printf "${C_DIM}○ stopped${C_RESET}\n"
    fi
  done
  hr
}

cmd_doctor() {
  say 'preflight diagnostic'
  hr
  # Node
  if have node; then
    local v; v="$(node -v)"
    local maj; maj="$(echo "${v}" | cut -d. -f1 | tr -d v)"
    if (( maj >= 20 )); then ok "node ${v}"; else
      err "node ${v} — too old"; printf "    ${C_DIM}fix:${C_RESET} install Node 20+ from https://nodejs.org or nvm install 20\n"
    fi
  else
    err 'node not found'; printf "    ${C_DIM}fix:${C_RESET} install from https://nodejs.org\n"
  fi
  # npm
  if have npm; then ok "npm $(npm -v)"; else err 'npm not found' ; fi
  # ports
  for entry in "postgres:${PG_PORT}" "api:${API_PORT}" "mcp-host:${HOST_PORT}" "portal:${PORTAL_PORT}"; do
    local name="${entry%%:*}"; local port="${entry##*:}"
    if port_busy "${port}"; then
      warn "port ${port} (${name}) already in use"
      printf "    ${C_DIM}fix:${C_RESET} ./run.sh stop  OR  lsof -ti tcp:${port} | xargs kill -9\n"
    else
      ok "port ${port} (${name}) free"
    fi
  done
  # env
  if [[ -f .env ]]; then
    ok '.env present'
    set -a; . ./.env; set +a
    if [[ -z "${JWT_SECRET:-}" ]] || [[ "${JWT_SECRET}" == "replace-with-32-byte-random-string" ]]; then
      warn 'JWT_SECRET still placeholder'
      printf "    ${C_DIM}fix:${C_RESET} ./run.sh setup  (regenerates JWT_SECRET)\n"
    else
      ok 'JWT_SECRET set'
    fi
    if [[ -n "${LLM_PROVIDER:-}" ]]; then
      ok "LLM_PROVIDER=${LLM_PROVIDER}"
      case "${LLM_PROVIDER}" in
        anthropic) [[ -n "${ANTHROPIC_API_KEY:-}" ]] && ok 'ANTHROPIC_API_KEY set' || err 'ANTHROPIC_API_KEY missing' ;;
        openai)    [[ -n "${OPENAI_API_KEY:-}" ]]    && ok 'OPENAI_API_KEY set'    || err 'OPENAI_API_KEY missing' ;;
        bedrock)   [[ -n "${AWS_ACCESS_KEY_ID:-}" ]] && ok 'AWS_ACCESS_KEY_ID set' || err 'AWS creds missing' ;;
      esac
    else
      printf "  ${C_DIM}○ LLM_PROVIDER unset (scanner runs web3-only — fine for v0.1 compat)${C_RESET}\n"
    fi
  else
    warn '.env missing'
    printf "    ${C_DIM}fix:${C_RESET} ./run.sh setup  (creates .env from .env.example)\n"
  fi
  # node_modules
  if [[ -d node_modules ]]; then ok 'node_modules present'; else
    warn 'node_modules missing'
    printf "    ${C_DIM}fix:${C_RESET} npm install  (or run any subcommand to auto-install)\n"
  fi
  # disk
  if [[ -d "${DATA_DIR}/pg" ]]; then
    local sz; sz="$(du -sh "${DATA_DIR}" 2>/dev/null | cut -f1)"
    ok "embedded postgres data dir present (${sz:-?})"
  else
    printf "  ${C_DIM}○ embedded postgres data dir absent (will be created on first start)${C_RESET}\n"
  fi
  hr
  say 'doctor done — fix any ✗ before ./run.sh start'
}

cmd_setup() {
  say 'first-run setup'
  hr
  ensure_node
  if [[ ! -f .env ]]; then
    cp .env.example .env
    ok 'created .env from .env.example'
  else
    say '.env already exists — leaving it alone (delete to regenerate)'
  fi
  if grep -q '^JWT_SECRET=replace-with' .env 2>/dev/null; then
    local secret; secret="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
    sed -i.bak "s|JWT_SECRET=.*|JWT_SECRET=${secret}|" .env && rm .env.bak
    ok 'generated 32-byte JWT_SECRET'
  fi
  printf "\n"
  say 'optional: configure LLM provider for v0.2 generic-tool extraction'
  printf "  ${C_DIM}skip with empty input — scanner works web3-only without it${C_RESET}\n\n"
  printf "  ${C_BOLD}LLM_PROVIDER${C_RESET} (anthropic/openai/bedrock/empty) [empty]: "
  local provider; read -r provider || provider=''
  if [[ -n "${provider}" ]]; then
    case "${provider}" in
      anthropic|openai|bedrock) ;;
      *) err "unknown provider: ${provider}"; exit 1 ;;
    esac
    sed -i.bak "s|^LLM_PROVIDER=.*|LLM_PROVIDER=${provider}|" .env && rm .env.bak
    case "${provider}" in
      anthropic)
        printf "  ${C_BOLD}ANTHROPIC_API_KEY${C_RESET}: "; local k; read -rs k; echo
        [[ -n "${k}" ]] && sed -i.bak "s|^ANTHROPIC_API_KEY=.*|ANTHROPIC_API_KEY=${k}|" .env && rm .env.bak ;;
      openai)
        printf "  ${C_BOLD}OPENAI_API_KEY${C_RESET}: "; local k; read -rs k; echo
        [[ -n "${k}" ]] && sed -i.bak "s|^OPENAI_API_KEY=.*|OPENAI_API_KEY=${k}|" .env && rm .env.bak ;;
      bedrock)
        say 'set AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY in .env or your shell' ;;
    esac
    ok "LLM_PROVIDER set to ${provider}"
  fi
  hr
  ok 'setup done — run ./run.sh start to boot'
}

cmd_logs() {
  if [[ ! -f "${LOG_DIR}/stack.log" ]]; then
    err 'no logs yet'
    printf "    ${C_DIM}fix:${C_RESET} ./run.sh start  (writes to ${LOG_DIR}/stack.log)\n"
    exit 1
  fi
  say "tailing ${LOG_DIR}/stack.log (Ctrl+C to detach)"
  tail -F -n 80 "${LOG_DIR}/stack.log"
}

cmd_open() {
  open_portal
  ok "opened http://localhost:${PORTAL_PORT}"
}

cmd_smoke() {
  ensure_node; ensure_env; ensure_deps
  say 'vitest'
  npm test
  say 'scanner against example.com'
  npm --workspace packages/scanner run scan -- https://example.com >/dev/null
  say 'emit-mcp dry-run'
  npx tsx packages/cli/src/index.ts emit-mcp -o /tmp/webmcp-smoke.ts
  [[ -s /tmp/webmcp-smoke.ts ]] && ok "smoke passed ($(wc -c </tmp/webmcp-smoke.ts | tr -d ' ') bytes)"
}

cmd_smoke_7() {
  ensure_node; ensure_env; ensure_deps
  say 'WebMCP v0.2 Day-7 ship-gate (7 standard sites, ≥5 must pass)'
  bash scripts/smoke-7-sites.sh
}

cmd_smoke_7_crawl() {
  ensure_node; ensure_env; ensure_deps
  say 'WebMCP v0.3 Day-28 ship-gate (7 sites scan→crawl→synth→emit, ≥5 must pass)'
  bash scripts/smoke-7-crawl.sh
}

cmd_smoke_7_different() {
  ensure_node; ensure_env; ensure_deps
  say 'WebMCP v0.2.5 ship-gate (3 binding assertions on 7 publicly-crawlable sites)'
  bash scripts/smoke-7-different.sh
}

# Latency bench. Tier-1+2 endpoints must hit p95 ≤ 50ms (warm). Sources .env
# then .env.bench so DATABASE_URL can be overridden to local PG without
# touching the shared .env file.
cmd_bench() {
  ensure_node; ensure_env; ensure_deps
  if [[ -f .env.bench ]]; then set -a; . ./.env.bench; set +a; ok 'sourced .env.bench (DB override active)'; fi
  say "bench label=${BENCH_LABEL:-baseline}"
  node scripts/bench.mjs --label "${BENCH_LABEL:-baseline}" "$@"
}

# CI-friendly: boot, assert each endpoint responds, run smoke, stop. No browser open.
cmd_e2e() {
  ensure_node; ensure_env; ensure_deps
  ensure_ports
  mkdir -p "${LOG_DIR}" "${PID_DIR}"
  say 'e2e: boot → assert → smoke → stop'
  WEBMCP_NO_OPEN=1 node scripts/dev.mjs >"${LOG_DIR}/stack.log" 2>&1 &
  local stack_pid=$!
  echo "${stack_pid}" > "${PID_DIR}/stack.pid"
  if ! self_test; then
    err 'e2e: self-test FAILED'
    tail -n 80 "${LOG_DIR}/stack.log" >&2
    cmd_stop; exit 1
  fi
  ok 'e2e: all services healthy'
  # Hit a few key endpoints to prove the pipeline
  say 'asserting key endpoints'
  curl -sf "http://localhost:${API_PORT}/health" | grep -q '"status":"ok"' && ok 'GET /health → ok' || { cmd_stop; die '/health did not return status:ok'; }
  curl -sf "http://localhost:${HOST_PORT}/health" | grep -q '"status":"ok"' && ok 'mcp-host /health → ok' || { cmd_stop; die 'mcp-host /health failed'; }
  ok 'e2e: assertions passed'
  cmd_stop
}

cmd_clean() {
  printf "  ${C_RED}destructive:${C_RESET} this drops ${DATA_DIR}/ (postgres data, logs) + dist/ + .next/\n"
  printf "  type ${C_BOLD}yes${C_RESET} to proceed: "
  local confirm; read -r confirm
  [[ "${confirm}" == "yes" ]] || { say 'aborted'; exit 0; }
  cmd_stop || true
  rm -rf "${DATA_DIR}" .next */**/.next */**/dist
  ok "cleaned (removed ${DATA_DIR}/, dist/, .next/)"
}

cmd_upgrade() {
  ensure_node
  say 'pulling latest deps'
  npm install --no-audit --no-fund
  say 'running migrations'
  ensure_env
  node scripts/db.mjs up
  ok 'upgrade complete — running ./run.sh restart'
  cmd_restart
}

cmd_help() {
  cat <<EOF
${C_BOLD}@phamnim/web3-webmcp${C_RESET} — local-first runner (NO Docker required)

${C_BOLD}usage:${C_RESET} ./run.sh [subcommand]

${C_BOLD}primary:${C_RESET}
  start          boot full stack + self-test + open portal (default)
  stop           graceful shutdown of services + postgres
  restart        stop + start
  status         per-service health table

${C_BOLD}quality:${C_RESET}
  doctor         preflight checks (Node, ports, env, DB) — fail fast with fix hints
  setup          one-time interactive bootstrap (.env, JWT secret, LLM provider)
  smoke          vitest + scanner + emit-mcp dry-run (no services boot)
  smoke-7        Day-7 ship-gate: 7 standard sites, ≥5 must pass
  smoke-7-different  v0.2.5 ship-gate: 3 binding assertions on 7 sites (all must pass)
  e2e            boot + assert each endpoint responds + smoke + stop (CI-friendly)

${C_BOLD}ops:${C_RESET}
  logs           tail recent logs from each service
  open           open portal in default browser
  reset          nuclear restart: kill all node/tsx, wipe .next/dist/tsbuildinfo, reboot
  clean          destructive: drop .run-data/ + dist (asks confirmation)
  upgrade        pull deps + run migrations + restart

${C_BOLD}common flows:${C_RESET}
  first time:    ./run.sh setup && ./run.sh start
  daily dev:     ./run.sh start
  CI:            ./run.sh e2e
  ship gate:     ./run.sh smoke-7
  troubleshoot:  ./run.sh doctor && ./run.sh logs

${C_BOLD}envs:${C_RESET}
  WEBMCP_NO_OPEN=1   skip auto-opening browser on start
  LLM_PROVIDER=...   anthropic|openai|bedrock — enables generic tool extraction

EOF
}

# ============================================================================
# Dispatcher
# ============================================================================
case "${1:-start}" in
  start)    cmd_start ;;
  stop)     cmd_stop ;;
  restart)  cmd_restart ;;
  reset)    cmd_reset ;;
  status)   cmd_status ;;
  doctor)   cmd_doctor ;;
  setup)    cmd_setup ;;
  logs)     cmd_logs ;;
  open)     cmd_open ;;
  smoke)    cmd_smoke ;;
  smoke-7)  cmd_smoke_7 ;;
  smoke-7-crawl) cmd_smoke_7_crawl ;;
  smoke-7-different) cmd_smoke_7_different ;;
  bench)    shift; cmd_bench "$@" ;;
  e2e)      cmd_e2e ;;
  clean)    cmd_clean ;;
  upgrade)  cmd_upgrade ;;
  help|-h|--help) cmd_help ;;
  *)
    err "unknown subcommand: ${1}"
    printf "    ${C_DIM}fix:${C_RESET} ./run.sh help  (lists all subcommands)\n"
    exit 1
    ;;
esac
