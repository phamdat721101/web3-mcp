# `@phamnim/web3-webmcp`

> **One npm package, 15 web3 primitives, 4 wallet adapters, MCP server companion emitter, no-code freemium portal — local-first, deploys in `docker compose up`.**

The canonical web3-aware **WebMCP** SDK. 3 lines of HTML attributes (declarative) or 5 lines of JS (imperative) make any web3 dApp agent-callable. Polyfilled via `@mcp-b/global` so it works in Chromium-family browsers today; ready for Chrome 146 native WebMCP. Companion MCP server emitter exposes the same catalog as a remote JSON-RPC 2.0 MCP for headless agents.

📖 Read [`PRODUCT.md`](./PRODUCT.md) first for the locked thesis · [`AGENTS.md`](./AGENTS.md) for AI-agent contributor rules.

---

## Repo map

```
packages/
  shared/      types, Primitive base, WalletAdapter, JWT, errors  (single source of truth)
  sdk/         @phamnim/web3-webmcp — declarative + imperative + 15 primitives + 4 adapters + emitter
  scanner/     static fetch + AST/regex + 15 detectors  (no Playwright)
  mcp-host/    Hono server serving localhost:3002/<slug> as JSON-RPC 2.0
  cli/         bin/web3-webmcp — login · whoami · quota · emit-mcp · upgrade
apps/
  api/         Hono backend — auth · scan · generate · x402 webhook
  portal/      Next.js 14 — 4-step wizard
examples/
  minimal.html
supabase/migrations/
deploy/        Dockerfile + Caddyfile
docker-compose.yml
```

---

## Run locally (~1 min on a fresh clone — no Docker required)

```bash
git clone … web-mcp && cd web-mcp
./run.sh                # boots postgres + migrations + api + portal + mcp-host
```

Postgres is bundled via `embedded-postgres` (npm) — a real Postgres binary that ships with `npm install`. **No Docker, no `brew install postgresql`, no system Postgres.** Data persists in `.run-data/pg/`.

Open `http://localhost:3000`, click **Sign in (dev)**, paste any URL → scan → generate → share.

Other run-modes:

```bash
./run.sh smoke          # vitest + scanner + emit-mcp dry-run (no services boot)
./run.sh status         # what's running
./run.sh stop           # stop services + postgres
./run.sh clean          # destructive: drop .run-data/ + dist
```

If you already have a Postgres running and want only Node services:

```bash
npm install
DATABASE_URL=… npm run db:migrate
npm run dev             # api(3001) + portal(3000) + mcp-host(3002)
```

### Use the SDK in your dApp

```html
<script type="module">
  import { initWeb3WebMCP, registerWeb3Tool, primitives } from 'https://esm.sh/@phamnim/web3-webmcp';
  await initWeb3WebMCP({ adapter: yourAdapter });
  registerWeb3Tool(primitives.walletConnect);
</script>
```

Or HTML-only:

```html
<form data-tool-name="payment.send" data-tool-description="Send USDC">
  <input name="to" data-tool-format="address" required />
  <input name="amount" type="number" required />
  <button>Send</button>
</form>
```

### Use the CLI

```bash
npx web3-webmcp login            # opens browser, saves ~/.webmcp/auth.json
npx web3-webmcp whoami
npx web3-webmcp quota            # live from API
npx web3-webmcp emit-mcp -o ./mcp-server.ts
npx web3-webmcp upgrade          # x402-USDC subscription (no Stripe)
```

---

## Deploy to a VPS (single command)

Provision an Ubuntu 22+ box with Docker. Then:

```bash
git clone … web-mcp && cd web-mcp
cp .env.example .env  &&  $EDITOR .env       # set DOMAIN, JWT_SECRET, PRIVY_*, X402_*
docker compose up -d --build
```

Caddy auto-issues HTTPS for `${DOMAIN}`. Services exposed:

| Path | Service |
|---|---|
| `https://<domain>/` | Next.js portal |
| `https://<domain>/api/*`, `/auth/*`, `/health` | api |
| `https://<domain>/mcp/<slug>` | mcp-host (JSON-RPC 2.0) |

To rotate: `docker compose pull && docker compose up -d`. To wipe: `docker compose down -v`.

---

## Architecture & SOLID anchors

1. **One `Primitive` base** (`packages/shared/src/primitive.ts`) — 20 implementations across 8 files, **zero copy-paste**. `definePrimitive(spec)` handles validation, error wrapping, browser-only enforcement.
2. **One `WalletAdapter` interface** — wagmi · walletconnect · privy · rainbowkit (composes wagmi). Primitives never import a concrete adapter.
3. **One `WebMCPError` class** — RFC-7807 problem+json. `code → status` map lives in one place. 402 includes `WWW-Authenticate: x402-USDC` for n-payment alignment.
4. **No Redis, no Stripe, no ORM** — in-memory rate-limit, x402-USDC subscription via n-payment, raw `pg` with parameterized queries.
5. **All files < 200 LOC.** All 22 build tasks documented in [`PRODUCT.md`](./PRODUCT.md) §9.

---

## Freemium model

- **Free**: 3 lifetime MCP generations across portal + SDK + CLI + agent-skill (one shared `userId`, atomic Postgres `FOR UPDATE` decrement).
- **Pro**: pay 5 USDC/month via x402 to treasury → n-payment webhook flips `users.tier='pro'` for 30 days. **No Stripe.**
- **402 alignment**: quota exhaustion returns HTTP 402 with `WWW-Authenticate: x402-USDC realm="…"` — same body across all surfaces.

Daily cron: `npm run db:expire` reverts past-due Pro subs to free (preserves existing MCPs — no clawback).

---

## License

MIT

---

## v0.2 — WebMCP Generator (any URL → 4-file paid bundle)

> Released Jun 19, 2026 · 85/85 tests green · honest Gstack 36/45.

v0.2 generalizes the SDK so **any URL** (web3 dApp or otherwise) can become a paid WebMCP. Two delivery modes:

- **Mode A (self-host)**: download a 4-file ZIP, deploy `webmcp-server.ts` yourself, run `npx web3-webmcp sign your-domain.com`. **100% USDC** of every paid tool call flows to you.
- **Mode B (hosted-proxy)**: paste 1 line in your `<head>`. We host on `mcp-host.phamnim.dev/h/<domain>/`. **90/10 split** (10% covers infra, weekly batch payouts).

### Quickstart (LLM analyze + Mode B)

```bash
# 1. First-time setup (interactive — sets JWT secret, optional LLM provider)
./run.sh setup

# 2. Boot full stack with self-test + auto-open portal
./run.sh start
# → portal at http://localhost:3000  ·  api :3001  ·  mcp-host :3002  ·  pg :54322
# → boots in ~5s, self-test polls each /health, opens portal in your browser

# 3. (optional) configure pluggable LLM provider for v0.2 generic-tool extraction
export LLM_PROVIDER=anthropic
export ANTHROPIC_API_KEY=sk-...
./run.sh restart
```

### Other run.sh subcommands

```bash
./run.sh status     # per-service health table
./run.sh doctor     # preflight: Node version, ports, env, DB — fail fast with fix hints
./run.sh logs       # tail aggregated stack log
./run.sh smoke      # 85 vitest + scanner + emit-mcp dry-run (no services boot)
./run.sh smoke-7    # Day-7 ship-gate: 7 standard sites, ≥5 must pass
./run.sh e2e        # CI-friendly: boot + assert /health on each service + smoke + stop
./run.sh restart    # stop + start
./run.sh upgrade    # pull deps + run migrations + restart
./run.sh open       # open portal in default browser
./run.sh clean      # destructive: drop .run-data/ + dist (asks confirmation)
./run.sh help       # full subcommand reference
```

### Mode A signing roundtrip

```bash
npx web3-webmcp sign your-domain.com
# → generates ed25519 keypair
# → signs ./public/.well-known/webmcp.json
# → prints DNS-TXT record to add: _webmcp.your-domain.com TXT "v=webmcp1; pubkey=..."
# → writes private key to .webmcp-your-domain.com.key.pem (mode 0600)

# Add the DNS-TXT record, then verify:
npx web3-webmcp verify your-domain.com
```

### Mode B revenue + weekly payout

Every paid tool call on Mode B inserts a row into `webmcp.revenue_ledger` via the SQL function `webmcp.record_paid_call(domain, amount)` — single source of truth for the 90/10 split.

```bash
# Dry-run by default — prints what would be paid out, no transactions sent
npm run db:payout

# Actually send transactions
PAYOUT_PRIVATE_KEY=0x... npm run db:payout -- --execute
```

### Day-7 ship-gate

```bash
./run.sh smoke-7        # scans 7 standard sites; ≥5 must pass
```

Without `LLM_PROVIDER`, only web3 sites pass (currently 5/7). With `LLM_PROVIDER` set, generic sites jump to passing too.

### Architecture (v0.2)

```
URL paste
   ↓
packages/scanner: static-fetch HTML + bundles  (existing, ~300-800ms)
   ↓
packages/scanner/analyze.ts: LLM extracts forms/links/JSON-LD as ToolPrimitive[]  (when LLM_PROVIDER set)
   ↓
packages/sdk/emitter: emitBundle() → 4 files
   ├── public/.well-known/webmcp.json   (with optional ed25519 signature)
   ├── public/webmcp-tools.js            (IIFE for <script> drop-in)
   ├── src/webmcp-server.ts              (Node MCP server with honesty + paidTool wrapping)
   └── README.md                         (deploy instructions, Mode A/B aware)
   ↓
Mode A: /api/v1/mcps/:slug/download streams ZIP
Mode B: mcp-host serves /h/:domain/{.well-known/webmcp.json, webmcp.js, api/mcp}
   ↓
Per paid call: insert webmcp.revenue_ledger via record_paid_call() (90/10 atomic)
   ↓
Weekly: npm run db:payout aggregates + emits one USDC transfer per owner
```

See [`PRODUCT.md` §12](./PRODUCT.md#12-v02--webmcp-generator-jun-19-upgrade) for the full anchor list and [`docs/v0.2-gstack-review.md`](./docs/v0.2-gstack-review.md) for the honest 15-frame self-review.
