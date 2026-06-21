# AGENTS.md — Conventions for AI Coding Agents

Read `PRODUCT.md` first for the locked thesis. This file is the **action catalog** for any AI agent working in this repo.

## Golden rules (do NOT break)

1. **One `Primitive` base, 15 implementations** — every primitive must be a `definePrimitive({...})` call in `packages/shared/src/primitive.ts` (or extends it). NEVER copy-paste boilerplate per primitive. If you find yourself writing 15 similar `try/catch + validate + execute` blocks, STOP and add a helper to `definePrimitive`.
2. **One `WalletAdapter` interface, 4 implementations** — wagmi, walletconnect, privy, rainbowkit. NEVER let primitives import concrete adapters; they receive an adapter via context.
3. **Errors as data** — throw `WebMCPError` from `@webmcp/shared`, never `new Error('...')`. The HTTP layer maps `code → status` exactly once.
4. **Essential files only** — do not create `index.ts` re-export files unless 3+ files in the same dir need a common entry. Do not create per-primitive folders. One file per category (`wallet.ts`, `tx.ts`, etc.).
5. **No god-files** — keep files < 200 LOC. If a file grows past 200 LOC, split by *primitive category*, not by class.
6. **No premature abstraction** — until 3 surfaces share logic, inline it. Then extract to `shared/`. Common offenders to AVOID: per-package logger wrappers, per-package config readers, per-package error classes.

## Commands you can run

| Command | What it does |
|---|---|
| `npm install` | install all workspaces |
| `npm run dev` | boot api(3001) + portal(3000) + mcp-host(3002) + sdk watcher |
| `npm run dev:api` / `dev:portal` / `dev:host` | boot single service |
| `npm run db:start` | start local Supabase (requires Docker) |
| `npm run db:migrate` | apply Postgres migrations |
| `npm run db:reset` | drop + recreate + reseed |
| `npm test` | vitest run all workspaces |
| `npm run typecheck` | `tsc -b` across all references |
| `npm run lint` | eslint |
| `npm run scan -- <url>` | run scanner CLI against a URL |
| `npx web3-webmcp <cmd>` | run CLI from `packages/cli` |

## Repo map

```
packages/
  shared/      DO NOT skip reading src/index.ts before adding to other packages
  sdk/         @phamnim/web3-webmcp (the npm package)
  scanner/     static fetch + AST-grep + 15 detectors (NO Playwright)
  mcp-host/    Hono server, hosts generated MCPs at /<slug>
  cli/         bin/web3-webmcp
apps/
  api/         Hono backend — auth, scan, generate, x402-webhook
  portal/      Next.js 14 wizard
examples/
  minimal.html
supabase/
  migrations/
```

## Adding a new primitive — exact recipe

1. Open the right category file (`packages/sdk/src/primitives/{wallet,tx,payment,defi,nft,bridge,governance,identity}.ts`).
2. Call `definePrimitive({ name, description, inputSchema, outputSchema, serverCompatible, execute })`.
3. The `execute` function receives `(args, ctx)` where `ctx.adapter: WalletAdapter`. Use `ctx.adapter.*` for all wallet ops — never import wagmi/privy/etc. directly.
4. Add 1 schema-validation test + 1 execute test (mock adapter).
5. Done. No registry edits needed — `definePrimitive` self-registers via the SDK init flow.

## Adding a new scanner detector — exact recipe

1. Open `packages/scanner/src/detectors.ts` (was `.json` until v0.2 — moved to TS because Node ESM caches JSON imports at the loader level and `tsx watch` does not reliably re-emit them on edit; the bug surfaced as "I changed detectors but the running API still uses the old version").
2. Append a new entry to the `DETECTORS` array: `{ name, weight?, anyOf: { addressesLower?, patterns?, imports? } }`. The detector engine handles the rest.
3. Add a fixture under `packages/scanner/test/fixtures/` if needed.
4. Done. No new code unless your detector requires custom logic — and if it does, add it to the **single** `runDetector` function in `index.ts`, not a per-detector file.

## Anti-patterns (will get reverted)

- ❌ Adding `dotenv.config()` to every package — done **once** at app entrypoints (api, portal, mcp-host).
- ❌ Adding a logger per package — `console.*` is fine for v1; promote to a real logger only when a real ops requirement appears.
- ❌ Using `axios` — `undici` (built-in `fetch`) is faster and zero-dep.
- ❌ Adding ORMs — we use raw `pg` with parameterized queries (3 tables, no need for an ORM tax).
- ❌ Creating a `utils/` folder — utilities go in the file that uses them, or in `shared/` if 2+ packages need them.
- ❌ Adding new packages without updating `tsconfig.json` `references` and `tsconfig.base.json` paths.

## When in doubt

Read `PRODUCT.md` again. If still in doubt, prefer **less code, fewer files, fewer dependencies**. The product wins by being deployable in `docker compose up`, not by being feature-rich.

---

## v0.2 conventions (Jun 19 upgrade)

The v0.2 generator (LLM analyze + 4-file bundle + Mode A/B + per-tool monetization + ed25519 signing + honesty envelope) ships ENTIRELY inside the existing monorepo. **0 new packages.** The boundaries below are load-bearing — preserve them.

### v0.2 anchors (don't break)

1. **One `LlmProvider` interface, 3 implementations** in `packages/shared/src/llm-provider.ts`. Selected via `LLM_PROVIDER` env. Adding a 4th provider (e.g. Ollama) = add one class implementing the interface + extend the factory switch. Never write a per-provider directory.
2. **One `wrapHonest()` helper** in `packages/shared/src/honesty.ts`. Applied at TWO places ONLY: (a) emitted server's `tools/call` handler in `packages/sdk/src/emitter/index.ts`, (b) hosted handler in `packages/mcp-host/src/index.ts`. Don't apply it inside primitives — that breaks the SDK's raw-value invoke contract and the 56 existing tests.
3. **One emitter file** `packages/sdk/src/emitter/index.ts` — keep all 6 emit functions (manifest, well-known, browser bundle, server, README, bundle orchestrator) in this single file. Splitting them per-file violates "essential files only" and forces cross-file context switching during bundle changes.
4. **One SQL function for revenue split** — `webmcp.record_paid_call(domain, amount)` in migration `20260619000001_v02_generator.sql`. NEVER duplicate the 90/10 math in TypeScript. Both `mcp-host` and `payout.mjs` go through the SQL function.
5. **One signing helper** in `packages/shared/src/signing.ts` (Node built-in `crypto`, no extra dep). Both CLI subcommands (`sign`, `verify`) and emitter consume it.

### Mode A vs Mode B decision table

| Aspect | Mode A (self-host) | Mode B (hosted-proxy) |
|---|---|---|
| Owner deploys | Yes — 4-file ZIP to their stack | No — paste 1 `<script>` tag |
| Endpoint serves | Owner's own domain | `mcp-host.phamnim.dev/h/<domain>/...` |
| Revenue | 100% to owner | 90% owner / 10% platform |
| Signing | `npx web3-webmcp sign <domain>` + DNS-TXT | Optional (manifest already trusted via mcp-host) |
| Code path | `/api/v1/mcps/:slug/download` (ZIP stream) | `/api/v1/generate` writes `hosted_domains` row + returns `<script>` tag |
| Storage | Owner-side (their stack) | `webmcp.hosted_domains` table |
| Payout | Direct via x402 to owner.payTo | Weekly batch via `npm run db:payout` |

### Adding a new LLM provider — exact recipe

1. Open `packages/shared/src/llm-provider.ts`.
2. Add a class `class FooProvider implements LlmProvider` with `id` and `complete()` (plain `fetch()`, no SDK).
3. Extend the factory `getLlmProvider()` switch.
4. Add 1 test to `packages/shared/src/v02.test.ts`.

### Adding a new revenue-split rule — exact recipe

1. Open `supabase/migrations/20260619000001_v02_generator.sql`.
2. Edit `webmcp.record_paid_call()` PL/pgSQL function (e.g. tier-based split, volume discount).
3. Add a regression test that asserts the new split via `select * from webmcp.record_paid_call('test.com', 1000, null)`.
4. NEVER add the math to TypeScript — single source of truth lives in SQL.

### v0.2 anti-patterns (will get reverted)

- ❌ Wrapping `definePrimitive` with the honesty envelope — breaks the SDK's invoke contract and 56 existing tests. Apply at the MCP boundary only.
- ❌ Adding Cloudflare Workers / Bedrock / Bright Data as required deps — pluggable via env, optional, fall back gracefully.
- ❌ Splitting the emitter into 4 files — single file, 6 helpers, ~270 LOC is the load-bearing structure.
- ❌ Duplicating the 90/10 split math in TypeScript — call `record_paid_call()` from SQL.
- ❌ Hosting Mode B on a different platform than the existing mcp-host service — that violates "simple to deploy" anchor.


---

## v0.3 conventions (Jun 20 upgrade — scan→crawl→translate→deploy)

The v0.3 multi-page crawler + site-graph synthesizer + agent-guidance emit ships ENTIRELY inside the existing monorepo. **0 new packages.** The boundaries below are load-bearing — preserve them.

### v0.3 anchors (don't break)

1. **One `Crawler` in one file** — `packages/scanner/src/crawler.ts` (~285 LOC, ≤300 budget). Inline types `CrawlResult`/`PageScan`/`CrawlOpts`. Fetcher + scan injectable via `opts` for tests (DI per SOLID-D anchor). NEVER add a Playwright path here — `AGENTS.md` anti-pattern list.
2. **One `Synthesizer` in one file** — `packages/scanner/src/synthesize.ts` (~223 LOC, ≤250 budget). Pure function. Locked `SYNTHESIS_SYSTEM_PROMPT` constant. ONE LLM call per crawl; if you need a second call, you broke the cost model. `parseSynthesisOutput` validates every workflow/decision references a real tool name; rejects + retries once on parse failure.
3. **Single emitter file invariant preserved** — `packages/sdk/src/emitter/index.ts` extended 266 → 440 LOC with 4 new helpers (`emitWorkflows`, `emitDecisionTree`, `emitAgentBriefing`, `emitSitemap`) + dual-path `emitBundle()`. **Type-only `SiteGraph` import from `@webmcp/scanner`** — no runtime coupling, no new dep. NEVER split this file per-helper.
4. **Mode B agent-guidance is pre-rendered ONCE on cache load** — `loadByDomain()` in `packages/mcp-host/src/index.ts` builds all 4 strings + a 16-char ETag eagerly. Routes serve cached strings + `If-None-Match` 304s. NEVER re-render per request.
5. **Idempotency on `runId`** — same `(url, ts)` → same sha256 runId. Re-crawls upsert. Re-synthesize upserts. Re-download streams pre-built bytes (Sprint 4 perf anchor for Tier-2 50ms).
6. **Feature-flag gate** — `FEATURE_V03_CRAWL=false` → all v0.3 endpoints 404. v0.2 path byte-identical. Default false. Flip in production after staging soak.
7. **Inline types beat type-explosion in `shared/`** — `CrawlResult`, `SiteGraph`, etc. live in their owning file (`crawler.ts`, `synthesize.ts`) and re-export via `scanner/index.ts`. Don't bloat `packages/shared/src/types.ts` with scanner-internal types.

### v0.3 anti-patterns (will get reverted)

- ❌ Adding Playwright to the crawler — static-fetch is the canonical path. JS-heavy sites use the `V03_CLOUDFLARE_CRAWL_FALLBACK` env-gated optional integration (deferred to v0.3.1+).
- ❌ Multiple LLM calls per synthesis — ONE call is the cost contract. If quality is bad, improve the prompt, not the call count.
- ❌ Splitting the emitter into `emit-workflows.ts`, `emit-decision-tree.ts`, etc. — single file invariant, 4 helpers.
- ❌ Adding `aws4fetch` to non-shared packages — it's an `optionalDependencies` in `@webmcp/shared` only, lazy-loaded by `BedrockProvider` so cold-start stays fast.
- ❌ Re-rendering Mode B artifacts per request — pre-render once on cache load. `CacheEntry.agentGuidance.{workflows,decisionTree,agentBriefing,sitemap,etag}` is the load-bearing struct.
- ❌ Bypassing the quota cache (`apps/api/src/routes.ts` `quotaCache`) — invalidate on `/generate` and `/webhooks/n-payment` only. Single source of truth in PG; cache is opportunistic 30s.

### Adding a new agent-guidance artifact — exact recipe

1. Add `emitFoo(graph: SiteGraph): string` helper to `packages/sdk/src/emitter/index.ts`.
2. Extend `BundleFiles` interface with optional `foo?: string`.
3. Populate `foo` inside `emitBundle()` when `opts.siteGraph` is provided.
4. Cache it on `loadByDomain()` in `mcp-host`. Append to the ETag-input string so cache-busting still works.
5. Add a Mode B route via `serveAgentGuidance(c, mime, 'foo')`.
6. Add 1 unit test in `emitter.test.ts`. Done. No new files.

### Performance contract (Sprint 4)

Every Tier-1 cacheable endpoint + Tier-2 idempotent endpoint MUST hit p95 ≤ 50ms (warm cache, local PG). Run `./run.sh bench` after any change to the hot path. Acceptable optimizations (in order of preference):

1. Pre-render at write time (Sprint 4 O2 pattern).
2. In-memory cache with explicit invalidator (Sprint 4 O4 pattern).
3. ETag + 304 (Sprint 4 O3 pattern).
4. Compress + prepared statement + pool tuning (Sprint 4 O5/O6/O7 pattern).
5. Last resort: rewrite the hot path. Don't add Redis.


---

## v0.2.5 conventions (Jun 26 upgrade — detection bug fix)

The v0.2.5 5-layer extraction strategy (DOM parser + WebMCP API detection + per-site corpus diversification + provenance-validated LLM translation + deterministic fallback) ships ENTIRELY inside the existing monorepo. **0 new packages. 2 essential new files in `packages/scanner/src/`.** The boundaries below are load-bearing — preserve them.

### v0.2.5 anchors (don't break)

1. **Two essential files only** — `packages/scanner/src/dom-parser.ts` (~206 LOC; types + body co-located) and `packages/scanner/src/webmcp-detector.ts` (~190 LOC). Splitting either further violates "essential files only"; merging them violates SRP. Splitting types into a sibling re-export is exactly the `index.ts`-equivalent this file forbids.
2. **`SOURCE_TYPES` is the single source of truth** in `packages/scanner/src/analyze.ts`. Both the `SYSTEM_PROMPT` (interpolated via `.join`) and `isValidPrimitive`'s switch arms read from it. Adding a new source type = ONE edit in this enum.
3. **Provenance contract is binding** — every emitted `GenericToolPrimitive` MUST have `source` + `sourceEvidence`; the validator drops mismatches via lowercase-substring match against the actual extracted signal. No copy-paste between the LLM prompt and the validator.
4. **`synthesizeWithoutLlm()` is the default-on fallback** — `LLM_PROVIDER` unset OR LLM throws → scanner emits per-DOM tools deterministically. No site is ever empty just because the LLM is down.
5. **Additive shape change only** — `DetectionResult` gains optional `domFeatures` + `webMCPCalls` (typed as `unknown` in `shared/types.ts` to keep `shared → scanner` direction one-way; scanner owns the rich types). Crawler `PageScan` inherits via the existing `DetectionResult & {...}` spread automatically.
6. **`scan()` is the only place L1+L2+L3 wire together** in `packages/scanner/src/index.ts`. Adding L4 (e.g. microformats v2) means appending one helper call here, not touching analyze / synthesize / emit.
7. **Smoke gate is binding** — `./run.sh smoke-7-different` runs 3 assertions across 7 publicly-crawlable sites (HN / Wikipedia / MDN / GitHub / StackOverflow / example.com / old.reddit.com). All 3 must pass on all 7 sites or the patch does not ship.

### Adding a new tool source type — exact recipe

1. Append the literal to `ToolSource` union in `packages/shared/src/types.ts`.
2. Append it to `SOURCE_TYPES` in `packages/scanner/src/analyze.ts` (the single source of truth).
3. Append a `case` arm in `isValidPrimitive`'s switch — describe the lowercase-substring rule against the relevant `DomFeatures` / `WebMCPCall` field.
4. Add 2 tests in `analyze.test.ts` — one PASS, one DROP.
5. SYSTEM_PROMPT auto-picks the new source via `.join` interpolation. No prompt edit.

### Adding a new declarative WebMCP shape — exact recipe

1. Open `packages/scanner/src/webmcp-detector.ts`. Append a regex constant + a `detectXyz(html, calls, seen)` helper.
2. Wire the helper into `detectWebMCP()` between the existing detect* calls (preserving first-source-wins dedup).
3. Add 1 test fixture + 1 negative-fixture test in `webmcp-detector.test.ts`.
4. Done. Acorn AST fallback already handles imperative variants; declarative shapes go through regex only.

### v0.2.5 anti-patterns (will get reverted)

- ❌ Adding regex-only DOM extraction back to `analyze.ts` — `dom-parser.ts` (linkedom) is the canonical path; the dropped `extract` / `extractLinks` helpers are intentionally gone.
- ❌ Splitting `dom-parser.ts` per shape (forms / tables / aria) — single file, types + body co-located.
- ❌ Duplicating `SOURCE_TYPES` between the prompt and validator — read from one constant.
- ❌ Skipping `synthesizeWithoutLlm` on the LLM-throws path — deterministic fallback is non-negotiable.
- ❌ Bumping `AST_MAX_CHARS` past 2MB without env override — V8 OOMs on multi-MB AST. Use `OPENX_AST_MAX_CHARS` env per-deployment.
- ❌ Adding a `*.fixtures.ts` directory to share HTML fixtures across tests — inline fixtures are smaller than a shared dir per AGENTS.md "do not create new file if not essential".


---

## v0.2.6 conventions (Jun 21 — Bedrock Bearer + free-everything)

Two surgical changes ship together: real Bedrock LLM via the new Bearer-token API key, and removal of every per-user limit.

### v0.2.6 anchors (don't break)

1. **`BedrockProvider` is one class with two auth modes** (`packages/shared/src/llm-provider.ts`). Single class, single `complete()`, branched on `apiKey` presence: `BEDROCK_API_KEY` set → plain `fetch` + `Authorization: Bearer`; otherwise lazy-load `aws4fetch` and SigV4. NEVER split into two provider classes — single source of truth for the request body shape.
2. **No SDK dep on the Bearer path** — `aws4fetch` stays an optional dep, lazy-loaded ONLY when SigV4 is needed. Cold-start cost is unchanged for Bearer users (the default).
3. **Verified Bedrock model id** — default in code + `.env.example` is `us.anthropic.claude-sonnet-4-5-20250929-v1:0` (US cross-region inference profile). Bare model ids like `anthropic.claude-sonnet-4-5-...` are rejected by Bedrock with "on-demand throughput isn't supported"; ALWAYS prefix with `us.` (or `eu.` / `apac.`) when using Sonnet 4.5+.
4. **`consumeQuota` is unlimited and never throws** (`apps/api/src/auth.ts`). Records `mcp_generations` for analytics; returns `-1`. The `webmcp.consume_free_quota` SQL function is no longer called from the hot path; preserved in the migration only for rollback. NEVER bring back the QUOTA_EXHAUSTED throw without product approval.
5. **`rateLimit` is a no-op** (`apps/api/src/routes.ts`). Function signature kept intact so the 4 existing call sites stay byte-identical; flipping limits back on is one edit. NEVER delete the call sites — that scatters the policy decision.
6. **JWT `quotaRemaining` is always `-1`** — `loginPrivy` + `/me/quota` + n-payment webhook all advertise unlimited. Portal hydration shows `∞`.

### v0.2.6 anti-patterns (will get reverted)

- ❌ Re-introducing `consume_free_quota()` calls in the hot path — analytics-only insert is sufficient; quota math is product policy, not infra.
- ❌ Per-route DDoS limits using ad-hoc `Map`s — if real limits are needed, do it in Caddy / Cloudflare / a single middleware, not scattered through routes.ts.
- ❌ Hard-coding the bare `anthropic.claude-...` model id without the inference-profile prefix.
- ❌ Two BedrockProvider classes (one for Bearer, one for SigV4) — single class with branched auth is the single-source-of-truth shape.
- ❌ Storing the real `BEDROCK_API_KEY` in any file under git — `.env` is gitignored; `.env.example` is the placeholder.
