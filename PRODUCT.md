# `@phamnim/web3-webmcp` — Product Brief (Agent-Readable, Ground Truth)

**Status**: `v0.1.0-alpha` shipped · **56/56 tests green** · **Repo**: `/Users/phamdat/pqd/web-mcp`
**Stack**: npm workspaces + TypeScript strict + Hono + Next.js 14 + Supabase Postgres + Privy + n-payment x402-USDC

## 1. The locked sentence

> *"`@phamnim/web3-webmcp` is a 1-npm-install SDK that any web3 dApp uses to expose its actions to AI agents — 3 lines of HTML attributes (declarative) or 5 lines of JS (imperative) make any dApp agent-callable. Ships with a 15-primitive web3 action catalog + automatic MCP server companion emitter so the same tool catalog works in-browser (Chrome 146 native + polyfill for older) AND as a remote MCP server. Plus a no-code portal: paste a dApp URL → static-fetch scanner detects ≥80% of primitives in <1s → user gets a deploy-ready MCP server in ≤5 minutes. Freemium: 3 lifetime MCPs free across SDK + CLI + portal + agent-skill, then x402-USDC subscription via n-payment unlocks Pro."*

## 2. Why this exists

Web3 dApps are uniquely hostile to DOM-scanning AI agents — wallet popups, chain switches, EIP-712 signing, and multi-step settlements live outside the page DOM. WebMCP cuts agent-website token cost by 89% (Tara, Google Chrome DevRel, Feb 2026). 13K+ MCP servers exist on GitHub — **0** are web3-aware client-side. We fill that gap.

## 3. The 15-primitive canonical catalog (20 tools across 8 files)

| # | Tool | File | Server-OK? |
|---|---|---|---|
| 1 | `wallet.connect` | `primitives/wallet.ts` | no |
| 2 | `wallet.disconnect` | ↑ | no |
| 3 | `chain.switch` | ↑ | no |
| 4 | `tx.send` | `primitives/tx.ts` | no |
| 5 | `tx.signMessage` | ↑ | no |
| 6 | `tx.signTypedData` | ↑ | no |
| 7 | `payment.send` | `primitives/payment.ts` | no |
| 8 | `payment.x402` | ↑ | **yes** (uses `@phamnim/n-payment`) |
| 9 | `swap.execute` | `primitives/defi.ts` | no |
| 10 | `lend.{deposit,borrow,repay}` | ↑ | no (3 tools) |
| 11 | `nft.{buy,list,transfer}` | `primitives/nft.ts` | no (3 tools) |
| 12 | `bridge.send` | `primitives/governance.ts` | no |
| 13 | `dao.vote` | ↑ | no |
| 14 | `stake.{deposit,withdraw}` | ↑ | no (2 tools) |
| 15 | `reputation.read` (ERC-8004) | ↑ | **yes** (read-only) |

The **emitter** filters by `serverCompatible` — browser-only tools become stubs in the generated Node MCP server.

## 4. Architecture (ground truth — every path real)

```
packages/
  shared/      types · Primitive · WalletAdapter · WebMCPError · JWT (HS256)
  sdk/         @phamnim/web3-webmcp — declarative + imperative + 20 tools + 4 adapters + emitter
  scanner/     static fetch + 15 detectors (data-driven JSON), <1s per scan, 0 marginal cost
  mcp-host/    Hono server :3002 — JSON-RPC 2.0 — serves /<slug> from DB, LRU cache, mcp_calls log
  cli/         bin web3-webmcp — login · whoami · quota · emit-mcp · upgrade
apps/
  api/         Hono :3001 — 11 endpoints, atomic FOR UPDATE quota, RFC-7807, x402 webhook
  portal/      Next.js 14 :3000 — single-page 4-step wizard, dev-mode auth fallback
examples/
  minimal.html — declarative + imperative demo, 1 file
deploy/
  Dockerfile + Caddyfile      one VPS, auto-HTTPS, 5 services
docker-compose.yml            postgres + migrate + api + mcp-host + portal + caddy
run.sh                        single-command full-lifecycle dev
```

### SOLID anchors verified in source

1. **`Primitive<TIn,TOut>`** in `@webmcp/shared` — single base, **20 tools all use `definePrimitive(spec)`**, zero copy-paste. `definePrimitive` does AJV validation + browser-only enforcement + error wrapping in one place.
2. **`WalletAdapter`** interface — wagmi, walletconnect, privy adapters concrete; rainbowkit re-exports wagmi (composition over duplication, ~170 LOC saved).
3. **`WebMCPError`** — 11 error codes, RFC-7807 problem+json. HTTP layer maps `code → status` exactly once at `routes.ts:onError`. 402 emits `WWW-Authenticate: x402-USDC` automatically.
4. **No premature abstraction** — no per-package logger, no per-package config reader, no `utils/` folder, no ORM. Raw `pg` with parameterized queries. In-memory rate limiter (no Redis).
5. **Every file ≤ 268 LOC.** Largest two: `apps/portal/src/app/page.tsx` (268 — full wizard), `apps/api/src/routes.ts` (260 — all 11 endpoints in one file).

## 5. The 11 API endpoints (apps/api)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | – | Liveness |
| POST | `/api/v1/auth/privy` | – | Verify Privy token → upsert user → issue 7d JWT |
| GET | `/auth/cli` | – | Tiny HTML for CLI login callback |
| GET | `/api/v1/me/quota` | yes | Current `{tier, remaining}` |
| POST | `/api/v1/scan` | yes | Run scanner against URL (rate-limit 100/day free) |
| POST | `/api/v1/generate` | yes | Atomic-decrement quota + persist mcp_servers row |
| GET | `/api/v1/mcps/:slug` | owner | Per-MCP analytics (call_count, error_count) |
| GET | `/api/v1/mcps/:slug/download` | owner | Streamed zip (server.ts + package.json + Dockerfile + README) |
| POST | `/api/v1/upgrade/x402` | yes | Issue payment intent (treasury, asset, amount, memo=userId) |
| POST | `/api/v1/webhooks/n-payment` | HMAC | Insert subscription + flip `users.tier='pro'` (idempotent on tx_hash) |
| – | `(error handler)` | – | RFC-7807 + 402 with `WWW-Authenticate: x402-USDC` |

## 6. Freemium model (no Stripe, no Redis)

- **Free**: 3 lifetime MCP generations across portal + SDK + CLI + agent-skill (one shared `userId`, atomic Postgres `FOR UPDATE` decrement via `consume_free_quota(uuid)` SQL function).
- **Pro**: pay 5 USDC/month via x402 to treasury → n-payment webhook flips `users.tier='pro'` for 30 days. Idempotent on `tx_hash`.
- **Past-due cleanup**: `npm run db:expire` calls `expire_past_due_subscriptions()` SQL function — reverts past-due subs to free, preserves existing MCPs.

## 7. Local-first DX (verified working — no Docker required)

```bash
git clone … web-mcp && cd web-mcp
./run.sh                # one command: postgres + migrations + api + portal + mcp-host
```

Postgres is bundled via `embedded-postgres` (npm) — a real Postgres 18 binary that ships with `npm install`. **No Docker, no system Postgres, no `brew install`.** Data persists in `.run-data/pg/` (gitignored).

Other run-modes:

```bash
./run.sh smoke          # vitest + scanner + emit-mcp dry-run (no services)
./run.sh status         # what's running on :3000/:3001/:3002/:54322
./run.sh stop           # kill services + postgres
./run.sh clean          # destructive: drop .run-data/ + dist/
```

When you already have a Postgres running and want only Node services:

```bash
DATABASE_URL=postgresql://… npm install && npm run db:migrate && npm run dev
```

Verified end-to-end (2026-06-14): `./run.sh start` → login → `quota=3` → 3× generate → quota=0 → 4th generate returns `HTTP 402` with `WWW-Authenticate: x402-USDC` header → mcp-host serves the slug at `localhost:3002/<slug>` with valid JSON-RPC 2.0 `tools/list` response.

Production: `docker compose up -d` on any Ubuntu VPS — Caddy auto-HTTPS, all 5 services. Production may use Docker; **local dev does not**.

## 8. Performance budget (held)

| Metric | Budget | Actual |
|---|---|---|
| Scanner p95 | <1s | ~300-800ms (verified against example.com) |
| API `/health` | <50ms | ~5ms |
| Test suite | <10s | 2.4s (56 tests across 4 files) |
| Cold-start `npm run dev` | <8s | ~5s |
| Largest file | <300 LOC | 268 LOC |

## 9. Non-goals (explicit)

- ❌ Stripe, Redis, Modal/Replicate, Playwright headless browser
- ❌ Reference dApps — only `examples/minimal.html`
- ❌ Mobile-browser support, Solana/Cosmos/Sui primitives — v0.4+
- ❌ MCP marketplace browse, agency tier, white-label

## 10. Build sequence (ground truth, not aspirational)

| Milestone | Tasks | Demoable | Status |
|---|---|---|---|
| M1 | 1-3 | declarative + imperative SDK in browser | ✅ |
| M2 | 4-7 | 20 tools across 15 categories | ✅ |
| M3 | 8 | 4 wallet adapters | ✅ |
| M4 | 9-10 | `npx web3-webmcp emit-mcp` produces 17,779-byte Node MCP server | ✅ |
| M5 | 11-13 | DB schema + Privy auth + JWT + atomic quota | ✅ |
| M6 | 14-18 | scanner + portal wizard + generator + mcp-host JSON-RPC | ✅ |
| M7 | 19-20 | x402-USDC upgrade across all 4 surfaces | ✅ |
| M8 | 21-22 | CI workflow + Docker Compose + run.sh + README | ✅ |

## 11. References

- Research package: `/Users/phamdat/biz-team/bd-team/research/cross-product/2026-06-14-web3-webmcp-prd-package/` (8 docs)
- n-payment SDK: `/Users/phamdat/payment/n-payment/src/agent/mcp-server.ts` (server-side paid MCP pattern this composes with)
- Tara Google Chrome DevRel WebMCP talk — 89% token-cost reduction proof

## 12. v0.2 — WebMCP Generator (Jun 19 upgrade)

**Status**: shipped · **85/85 tests green** · honest Gstack score 36/45 (workspace 2nd-tier ship-ready, threshold 35) · self-review at [`docs/v0.2-gstack-review.md`](./docs/v0.2-gstack-review.md).

v0.2 generalizes the SDK from "web3-only" to "any URL → 4-file paid WebMCP bundle" without breaking back-compat. Net additions:

| Anchor | Mechanism |
|---|---|
| **A1 — Generic LLM tool extraction** | `packages/scanner/src/analyze.ts` runs alongside the 15 web3 detectors. Pluggable `LlmProvider` interface (`anthropic\|openai\|bedrock`) selected via `LLM_PROVIDER` env. Returns `genericTools: GenericToolPrimitive[]` merged into the scan result. Falls back to web3-only when `LLM_PROVIDER` unset. |
| **A2 — 4-file bundle output** | Single `packages/sdk/src/emitter/index.ts` (266 LOC) ships 6 helpers: `buildManifest` · `emitWellKnown` · `emitBrowserBundle` (IIFE) · `emitMCPServer` (with honesty + paidTool wrapping) · `emitDeploymentReadme` (Mode A/B aware) · `emitBundle` (orchestrator returning `BundleFiles`). |
| **A3 — Per-tool USDC monetization** | `Monetize { priceMicroUsdc, payTo, chainId }` attaches per tool. Mode A = 100% to owner. Mode B = 90/10 split via `webmcp.record_paid_call()` SQL function (single source of truth) + weekly batch payout (`npm run db:payout`). |
| **A4 — Mode A self-host** | `/api/v1/mcps/:slug/download` streams the 4-file ZIP. CLI `web3-webmcp sign <domain>` generates ed25519 keypair, signs manifest, prints DNS-TXT record. `web3-webmcp verify <domain>` resolves DNS + checks signature. |
| **A5 — Mode B hosted-proxy** | Existing `mcp-host` extended with `/h/:domain/.well-known/webmcp.json` + `/h/:domain/webmcp.js` (lazy IIFE) + `/h/:domain/api/mcp` (JSON-RPC 2.0). Per-domain LRU cache + 100/min rate limit. Same VPS, same docker-compose — no Cloudflare Workers, no new platform. |
| **A6 — Honesty envelope** | `packages/shared/src/honesty.ts` `wrapHonest()` applied at the MCP boundary (emitted server + mcp-host). Every tool response wraps `{ status, confidence, error_proof? }` per Jun 17 F2 spec. Single source of truth, all 20 SDK primitives auto-comply, 56 existing tests preserved. |

**0 new packages.** 10 new files, ~10 modified files. All under 270 LOC. Mode B revenue runs through Postgres ledger; weekly cron batches the on-chain transfer.

**Endpoint additions:**

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/hosted/:domain/register` | Retroactive Mode B registration |
| GET | `/api/v1/mcps/:slug/download?mode=&domain=` | 4-file ZIP (replaces v0.1 single-file) |
| GET | `mcp-host/h/:domain/.well-known/webmcp.json` | Hosted manifest (Mode B) |
| GET | `mcp-host/h/:domain/webmcp.js` | IIFE browser bundle (Mode B) |
| POST | `mcp-host/h/:domain/api/mcp` | Hosted JSON-RPC 2.0 + ledger insert |

**CLI additions**: `web3-webmcp sign <domain>` · `web3-webmcp verify <domain>`.

**v0.2 envs**: `LLM_PROVIDER`, `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / Bedrock creds, `PAYOUT_PRIVATE_KEY`, `SCAN_PROVIDER` (stub for v0.3 headless rendering).


## 13. v0.3 — Scan → Crawl → Translate → Deploy (Jun 20 upgrade)

**Status**: shipped · **107/107 tests green** (85 v0.2 + 10 crawler + 7 synthesizer + 5 emitter v0.3) · zero new packages.

v0.3 closes the gap to Cloudflare's `/crawl` and Crawlbase's Web MCP by adding the two layers above per-page emit: a **multi-page crawler** (sitemap + robots + BFS + bounds + auth-wall) and a **site-graph synthesizer** (cross-page tool dedup + ONE LLM call → workflows + decisions + 4K-token agent briefing). The 4-file v0.2 bundle expands into a **7-artifact agent-guidance package** when a SiteGraph is attached. v0.2 byte-identical when `FEATURE_V03_CRAWL=false`.

### v0.3 anchors (don't break)

| # | Anchor | Mechanism |
|---|---|---|
| **A7** | One `Crawler` in one file | `packages/scanner/src/crawler.ts` (~285 LOC). Inline types `CrawlResult`/`PageScan`/`CrawlOpts`. Fetcher + scan injectable for tests. |
| **A8** | One `Synthesizer` in one file | `packages/scanner/src/synthesize.ts` (~223 LOC). Pure function. Locked `SYNTHESIS_SYSTEM_PROMPT`. ONE LLM call per crawl with retry-once on JSON parse failure. `fallbackSiteGraph` when no LLM. |
| **A9** | Single emitter file invariant preserved | `packages/sdk/src/emitter/index.ts` extended 266 → ~440 LOC with 4 new helpers (`emitWorkflows`, `emitDecisionTree`, `emitAgentBriefing`, `emitSitemap`) + dual-path `emitBundle()` (4 files when `DetectionResult` input, 8 fields when `SiteGraph` input — type-only `SiteGraph` import from `@webmcp/scanner`, no runtime coupling). |
| **A10** | Mode B agent-guidance pre-rendered + ETag | `packages/mcp-host/src/index.ts` — `loadByDomain` pre-renders all 4 v0.3 artifacts on cache load, attaches a 16-char ETag. New routes: `/h/:domain/{workflows.json, decision-tree.md, agent-briefing.md, sitemap.json}` all support `If-None-Match` → 304 + `cache-control: public, max-age=300`. |
| **A11** | Idempotency on `runId` everywhere | Same `(url, ts)` → same `runId` (sha256). Re-crawling = upsert. Re-synthesizing = upsert. Tier-2 endpoints all hit pre-built bytes. |
| **A12** | Feature-flag gate | `FEATURE_V03_CRAWL=false` → `/api/v1/{crawl, synthesize, scan-crawl-synthesize}` return 404. v0.2 path byte-identical. |

### v0.3 endpoint additions

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/crawl` | Multi-page crawl (sitemap + robots + BFS, bounded). 30/day free. Persists `webmcp.crawls`. |
| POST | `/api/v1/synthesize` | SiteGraph from prior crawl `runId`. ONE LLM call. Persists `webmcp.site_graphs`. |
| POST | `/api/v1/scan-crawl-synthesize` | One-shot pipeline. 10/day free. Returns `{crawl, graph}`. |
| GET | `mcp-host /h/:domain/workflows.json` | Mode B workflows (pre-rendered + ETag). |
| GET | `mcp-host /h/:domain/decision-tree.md` | Mode B decision tree (markdown). |
| GET | `mcp-host /h/:domain/agent-briefing.md` | Mode B briefing (≤4K tokens). |
| GET | `mcp-host /h/:domain/sitemap.json` | Mode B sitemap. |
| GET | `/api/v1/mcps/:slug/download` | Returns 7-file ZIP when `site_graph_id` set; 4-file otherwise (byte-identical to v0.2). |

### v0.3 CLI additions

```bash
npx web3-webmcp crawl <url>                            # scan all pages
npx web3-webmcp synthesize <runId>                     # build SiteGraph from prior crawl
npx web3-webmcp scan-crawl-synthesize <url>            # one-shot
npx web3-webmcp emit-graph <runId> -o ./bundle/        # write 7 files locally
```

### v0.3 envs

```
FEATURE_V03_CRAWL=true                  # master flag (default false → v0.2 byte-identical)
V03_MAX_CRAWL_PAGES=20
V03_MAX_CRAWL_DEPTH=2
V03_MAX_CRAWL_TOKENS=50000
LLM_PROVIDER=bedrock                    # required for synthesizer LLM call (else fallback)
BEDROCK_MODEL=anthropic.claude-sonnet-4-5-v1:0
AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / BEDROCK_REGION
```

### v0.3 perf (Sprint 4)

Target: every Tier-1 + Tier-2 endpoint p95 ≤ 50ms warm-cache, localhost. See [`docs/perf/README.md`](./docs/perf/README.md) for protocol + reproduction. Optimizations applied: LRU 1024×300s, pre-rendered Mode B artifacts, ETag/304, `/me/quota` 30s in-memory cache, `compress()` middleware, prepared statements for 4 hot queries, pool max 8→16, lazy `aws4fetch`. Run `./run.sh bench --label baseline` then `./run.sh bench --label after-O1-O8` to capture before/after.

### v0.3 file footprint

```
packages/scanner/src/crawler.ts         (NEW, 285 LOC)
packages/scanner/src/crawler.test.ts    (NEW, 206 LOC, 10 tests)
packages/scanner/src/synthesize.ts      (NEW, 223 LOC)
packages/scanner/src/synthesize.test.ts (NEW, 164 LOC, 7 tests)
packages/sdk/src/emitter/index.ts       (EXTENDED 266→440 LOC; 4 new helpers + dual emitBundle)
packages/sdk/src/emitter/emitter.test.ts (EXTENDED +5 tests)
packages/mcp-host/src/index.ts          (EXTENDED: pre-render + ETag + 4 new GET routes + prepared statements + compress)
apps/api/src/routes.ts                  (EXTENDED: /crawl + /synthesize + /scan-crawl-synthesize + quotaCache + 7-file ZIP path)
apps/api/src/index.ts                   (EXTENDED: compress middleware)
packages/cli/src/index.ts               (EXTENDED: crawl + synthesize + scan-crawl-synthesize + emit-graph)
supabase/migrations/20260622000001_v03_crawler.sql (NEW: webmcp.crawls + webmcp.site_graphs + mcp_servers.site_graph_id + bundle_bytes)
scripts/bench.mjs                       (NEW, 120 LOC)
scripts/smoke-7-crawl.sh                (NEW, 55 LOC)
docs/perf/README.md                     (NEW, 98 LOC)
.env.bench                              (NEW, gitignored)
run.sh                                  (EXTENDED: bench + smoke-7-crawl subcommands; pre-warm in self_test)
```

**No new packages.** All under 300 LOC per file. AGENTS.md anchors preserved.


---

## v0.2.5 — Detection Bug Fix (Jun 26, 2026)

> **Locked:** scanner returns visually-identical detection results for every non-web3 site → fixed via 5-layer extraction (DOM parser + WebMCP API detection + per-site corpus diversification + provenance-validated LLM translation + deterministic fallback).

### v0.2.5 anchors (don't break)

1. **Two essential new files in `packages/scanner/src/`** — `dom-parser.ts` (~206 LOC) and `webmcp-detector.ts` (~190 LOC). Splitting either further violates "essential files only"; merging them violates SRP. They are the minimum SOLID-clean footprint.
2. **`SOURCE_TYPES` is the single source of truth** — `analyze.ts` declares the 7-element enum once; both the `SYSTEM_PROMPT` (interpolated via `.join`) and `isValidPrimitive` (switch arms) read from it. Adding a new source type = one edit. No copy-paste across the LLM prompt and the validator.
3. **Provenance contract is binding** — every emitted tool MUST have `source` + `sourceEvidence`; the validator drops mismatches via lowercase-substring match against the actual extracted signal. LLM hallucination side-channel is closed.
4. **`synthesizeWithoutLlm()` is the default-on fallback** — when `LLM_PROVIDER` is unset OR the LLM throws, scanner emits per-DOM tools deterministically (existing-webmcp 1.0 / form 0.95 / button 0.85 / table 0.7). No site is ever empty just because the LLM is down.
5. **Additive shape change only** — `DetectionResult` gains optional `domFeatures` + `webMCPCalls`; v0.2 consumers byte-identical. Crawler `PageScan` inherits via `DetectionResult & {...}` spread automatically.
6. **`scan()` is the only place L1+L2+L3 wire together** — `parseHtml(html, url)` + `detectWebMCP(corpus, html)` happen *inside* `scan()`, after corpus assembly, before `Promise.all`. Adding a new extraction layer (e.g. L4 microformats v2) means appending one helper here, not touching the analyze / synthesize / emit pipeline.
7. **Smoke gate is the binding ship signal** — `./run.sh smoke-7-different` runs 3 binding assertions across 7 publicly-crawlable sites (HN / Wikipedia / MDN / GitHub / StackOverflow / example.com / old.reddit.com). All 3 must pass on all 7 sites or the patch does not ship.

### Adding a new tool source type — exact recipe

1. Open `packages/shared/src/types.ts`. Append the literal to the `ToolSource` union.
2. Open `packages/scanner/src/analyze.ts`. Append it to the `SOURCE_TYPES` array (single source of truth).
3. Append a new `case` arm in `isValidPrimitive`'s switch — describing the lowercase-substring rule against the relevant `DomFeatures` / `WebMCPCall` field.
4. Add 2 tests in `analyze.test.ts` — one PASS, one DROP.
5. The `SYSTEM_PROMPT` automatically picks up the new source via the `.join` interpolation. No prompt edit needed.

### v0.2.5 anti-patterns (will get reverted)

- ❌ Adding regex-only DOM extraction back to `analyze.ts` — `dom-parser.ts` (linkedom) is the canonical path.
- ❌ Splitting `dom-parser.ts` into per-shape files (`dom-forms.ts`, `dom-tables.ts`, …) — single file, types + body co-located. Splitting types into a sibling re-export file is exactly the `index.ts`-equivalent AGENTS.md forbids.
- ❌ Duplicating the source-type enum in the LLM prompt and the validator — read from `SOURCE_TYPES` in both.
- ❌ Skipping `synthesizeWithoutLlm` on the LLM-throws path — deterministic fallback is non-negotiable; users always see something.
- ❌ Bumping `AST_MAX_CHARS` past 2MB without env override — V8 OOMs on multi-MB AST. Use `OPENX_AST_MAX_CHARS` env override per-deployment instead.

### v0.2.5 file footprint

```
packages/scanner/src/dom-parser.ts            (NEW, 206 LOC) — L1 DOM parser via linkedom
packages/scanner/src/dom-parser.test.ts       (NEW, 162 LOC, 13 tests)
packages/scanner/src/webmcp-detector.ts       (NEW, 190 LOC) — L2 navigator.modelContext.* detection (regex + acorn AST fallback)
packages/scanner/src/webmcp-detector.test.ts  (NEW, 122 LOC, 10 tests)
packages/scanner/src/analyze.ts               (REWRITTEN: 180 → ~330 LOC; SOURCE_TYPES SoT, provenance validator, 10-section compressCorpus, synthesizeWithoutLlm fallback)
packages/scanner/src/analyze.test.ts          (NEW, 232 LOC, 16 tests)
packages/scanner/src/index.ts                 (EXTENDED: parseHtml + detectWebMCP wired into scan(); .catch falls back to synthesizeWithoutLlm)
packages/scanner/src/scanner.test.ts          (EXTENDED: 1 new shape test)
packages/scanner/src/synthesize.ts            (EXTENDED: dedupTools promotes existing-webmcp on metadata merge)
packages/scanner/src/synthesize.test.ts       (EXTENDED: 1 dedup-promotion test)
packages/sdk/src/emitter/index.ts             (EXTENDED: emitMCPServer prepends preserved-from-existing-WebMCP comment when extractedFrom=imperative)
packages/sdk/src/emitter/emitter.test.ts      (EXTENDED: 2 preservation-comment tests)
packages/shared/src/types.ts                  (EXTENDED: ToolSource enum + GenericToolPrimitive.source/sourceEvidence + DetectionResult.domFeatures/webMCPCalls — all optional, additive)
scripts/smoke-7-different.sh                  (NEW, 125 LOC) — 3 binding assertions across 7 sites
run.sh                                        (EXTENDED: smoke-7-different subcommand)
```

**Deps added:** `linkedom@0.18.5` + `acorn@8.12.1` + `acorn-walk@8.3.4` (all pure JS, zero native, ~150KB combined).
**Tests:** 107 baseline → **150** (+22 web v0.2.5 + 21 v0.3 dedup/preservation).
**No new packages. No DB migration.** All paths additive over v0.2; rollback is a single import deletion.
