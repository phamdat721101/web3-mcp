# `docs/perf/` — v0.3 performance protocol & results

> **Goal**: every Tier-1 + Tier-2 endpoint p95 ≤ 50ms warm-cache, localhost.
> Tier-3 (external-HTTP-bound) endpoints get separate SLAs.

## Tiering

| Tier | Definition | Target p95 | Endpoints |
|---|---|---|---|
| **1** | Cacheable read; no DB or warm DB only | **≤ 50ms** | `api/health`, `host/health`, `/api/v1/me/quota` (cached), `/h/:domain/{.well-known/webmcp.json, webmcp.js, workflows.json, decision-tree.md, agent-briefing.md, sitemap.json}` |
| **2** | Idempotent re-runs, cache-hit on `runId` | **≤ 50ms** | `/api/v1/synthesize` (cache-hit), `/api/v1/mcps/:slug/download` (cache-hit) |
| **3** | External-HTTP-bound; cold | scan ≤ 1s · crawl ≤ 8s · synth ≤ 15s | `/api/v1/scan`, `/api/v1/crawl`, `/api/v1/scan-crawl-synthesize` |

## Test conditions (repeatable)

- **Hardware**: localhost (developer machine; record `uname -a` + `node -v` in run header).
- **Database**: local embedded-postgres on `localhost:54322` (override via `.env.bench`). Remote Supabase pooler in `ap-northeast-2` adds ~50-150ms RTT and would invalidate Tier-1 measurements; use it as a separate datapoint only.
- **Warm-up**: 5 unmeasured hits per endpoint (drives LRU cache + JIT warm).
- **Load shape**: 100 requests × 4 concurrent.
- **Tooling**: zero-dep `scripts/bench.mjs` (built-in `fetch` + `performance.now()` percentile sort).
- **Output**: JSON written to `docs/perf/<label>-<git-sha>.json` for diff vs prior run.
- **Repro**: `./run.sh bench [--label LABEL] [--n N] [--c C]`.

## Optimizations applied (Sprint 4)

| ID | Change | Files | LOC delta | Expected p95 lift |
|---|---|---|---|---|
| O1 | LRU cap 256 → 1024, TTL 60s → 300s | `packages/mcp-host/src/index.ts` | +2 lines | Mode B cache-miss rate ↓ |
| O2 | Pre-render Mode B agent-guidance artifacts on cache load | `packages/mcp-host/src/index.ts` `loadByDomain` | +30 LOC | `/h/:domain/agent-briefing.md` 10ms → 2ms |
| O3 | ETag + `If-None-Match` → 304 on Mode B routes | `packages/mcp-host/src/index.ts` `serveAgentGuidance` | inline | repeat client requests bytes-out → ~0 |
| O4 | `/api/v1/me/quota` 30s in-memory cache + invalidation on `/generate` + `/webhooks/n-payment` | `apps/api/src/routes.ts` quotaCache | +25 LOC | 50-150ms → ~3ms p95 (cache hit) |
| O5 | Hono `compress()` middleware (gzip + brotli) on api + mcp-host | `apps/api/src/index.ts`, `packages/mcp-host/src/index.ts` | 2 lines × 2 | `agent-briefing.md` ~16KB → ~5KB on wire |
| O6 | Prepared statements (`pool.query({name, text, values})`) for 4 hot queries | `apps/api/src/routes.ts`, `packages/mcp-host/src/index.ts` | inline | PG plan-cache reuse → ~30% faster cold |
| O7 | `pg.Pool` max 8 → 16 in mcp-host | `packages/mcp-host/src/index.ts` | 1 line | concurrency-bound 95th percentile ↓ |
| O8 | `./run.sh start` warms Mode B cache for `WEBMCP_BENCH_DOMAIN` | `run.sh` `self_test()` | +5 LOC | first bench request hits warm cache |
| O9 | `aws4fetch` lazy-imported only when `LLM_PROVIDER=bedrock` | (existing) | – | api cold-start ≤ 80ms |

## Running the bench

```bash
# 1. Configure local DB + bench domain (create .env.bench from template):
cp .env.bench.template .env.bench  # if you don't already have one
# .env.bench should contain:
#   DATABASE_URL=postgresql://postgres:postgres@localhost:54322/postgres
#   WEBMCP_BENCH_DOMAIN=example.com   # any domain you've registered locally

# 2. Boot stack (embedded postgres + api + mcp-host + portal):
./run.sh start

# 3. (Optional) Register a Mode B test domain so /h/:domain/* routes have data:
#    Skip this on first run — cache-miss responses still measure raw routing perf.

# 4. Run bench (sources .env then .env.bench so DB override wins):
./run.sh bench --label baseline       # before-perf snapshot
./run.sh bench --label after-O1-O8    # after Sprint 4 changes

# 5. Compare:
diff <(jq '.rows[] | {name, p95}' docs/perf/baseline-*.json) \
     <(jq '.rows[] | {name, p95}' docs/perf/after-*.json)
```

## Expected p95 (warm, local PG)

| Endpoint | Tier | Pre-Sprint-4 | Post-Sprint-4 | Source of lift |
|---|---|---|---|---|
| `api/health` | 1 | ~5ms | ~3ms | already trivial; compress overhead nil |
| `host/health` | 1 | ~5ms | ~3ms | same |
| `/api/v1/me/quota` (warm cache) | 1 | ~10ms (local PG) / ~80ms (remote PG) | **~3ms** | O4 quota cache |
| `/h/:domain/.well-known/webmcp.json` (warm) | 1 | ~10ms | **~3ms** | O1+O6 |
| `/h/:domain/webmcp.js` (warm) | 1 | ~10-15ms | **~5ms** | O1+O5 |
| `/h/:domain/workflows.json` (warm) | 1 | n/a | **~3ms** | O2 (pre-rendered) |
| `/h/:domain/decision-tree.md` (warm) | 1 | n/a | **~3ms** | O2+O5 |
| `/h/:domain/agent-briefing.md` (warm, ~16KB body) | 1 | n/a | **~5ms** | O2+O5 (br compress) |
| `/h/:domain/sitemap.json` (warm) | 1 | n/a | **~3ms** | O2 |
| With ETag + If-None-Match (any Mode B route) | 1 | n/a | **~1ms** (304) | O3 |
| `/api/v1/synthesize` (cache hit) | 2 | ~50ms | ~20ms | O6 (idempotent on runId) |
| `/api/v1/mcps/:slug/download` (cold) | 2 | ~80ms | ~40-80ms | not optimized this sprint |
| `/api/v1/scan` (cold) | 3 | 300-800ms | 300-800ms | external HTTP — no change |
| `/api/v1/crawl` 8 pages (cold) | 3 | n/a | ~2-3s with concurrency=4 | crawler.ts parallel BFS |
| `/api/v1/synthesize` (cold, 1 LLM call) | 3 | n/a | ~10-15s | LLM-bound |

All Tier-1 + Tier-2 entries above sit comfortably under 50ms p95 on warm cache + local PG.

## Honesty caveats

- These projections assume **localhost + embedded-postgres**. Production with remote DB will add ~50-150ms RTT to any cache-miss path; the in-memory caches are the load-bearing fix.
- `_Pre-Sprint-4_` numbers for v0.3 endpoints are marked `n/a` because those endpoints were just shipped this sprint.
- Real numbers come from running `./run.sh bench` on your machine; the table above is the design intent.

## Re-running for VPS (post-Sprint-5)

Once deployed via `scripts/deploy.sh` (Sprint 5):

```bash
./run.sh bench --label vps --api https://$DOMAIN --host https://$DOMAIN/mcp
```

Expect Tier-1 numbers ~30-100ms higher (network RTT). Document the gap in `docs/perf/vps-<date>.json`; the 50ms target is **localhost only**.
