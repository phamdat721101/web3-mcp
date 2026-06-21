/**
 * All HTTP routes for apps/api. Single file by design — < 300 LOC.
 * Splits per-route only when one route grows past 80 LOC (none yet).
 */

import { Hono } from 'hono';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { nanoid } from 'nanoid';
import { allPrimitives, buildManifest, emitBundle } from '@phamnim/web3-webmcp';
import { scan } from '@webmcp/scanner';
import { crawl, synthesize, type CrawlOpts, type CrawlResult, type SiteGraph, type SynthesizeOpts } from '@webmcp/scanner';
import {
  WebMCPError,
  buildHandoff,
  isWebMCPError,
  issueJWT,
  type DeliveryMode,
  type JWTPayload,
  type Monetize,
  type Surface,
} from '@webmcp/shared';
import { consumeQuota, loginPrivy, requireAuth, rememberJwtSecret, verifyPrivyToken } from './auth.js';
import { pool } from './db.js';

type Vars = { Variables: { jwt: JWTPayload } };
export const routes = new Hono<Vars>();

/**
 * Lazy env reader — resolved on each request so values set after module load
 * (e.g. X402_TREASURY_ADDRESS derived from PRIVATE_KEY in apps/api/src/index.ts)
 * are picked up correctly. Single source of truth for runtime config.
 */
const cfg = () => ({
  treasury: process.env.X402_TREASURY_ADDRESS ?? '0x0000000000000000000000000000000000000000',
  usdc: process.env.X402_USDC_ADDRESS ?? '',
  chainId: Number(process.env.X402_CHAIN_ID ?? 8453),
  proPrice: process.env.X402_PRO_PRICE_USDC ?? '5',
  npaySecret: process.env.N_PAYMENT_WEBHOOK_SECRET ?? 'dev-webhook-secret',
  apiBase: process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001',
  /**
   * Portal base — where the user-facing /upgrade page lives.
   * Distinct from `apiBase` because the API server (Hono) has no /upgrade route;
   * the page is rendered by Next.js in apps/portal. Pointing the upgrade_url at
   * apiBase produces 404 (the bug fixed in v0.2.5.1).
   */
  portalBase: process.env.NEXT_PUBLIC_PORTAL_BASE_URL ?? 'http://localhost:3000',
  mcpHostBase: process.env.NEXT_PUBLIC_MCP_HOST_BASE_URL ?? 'http://localhost:3002',
});

// In-memory rate limiter (per-userId, per-window). No Redis.
// v0.2.6 — all features free, no per-user limits. The function is kept as a
// no-op so the 4 existing call sites stay byte-identical and DDoS-grade limits
// can be re-introduced later via a single edit here. NOT removed entirely
// to honor "do not edit too much" + back-compat.
const rl = new Map<string, { count: number; resetAt: number }>();
function rateLimit(_userId: string, _key: string, _limit: number, _windowMs: number): void {
  void rl; // keep map import alive; future limits can flip back here
  return;
}

// Sprint 4 perf — in-memory quota cache. 30s TTL. Invalidated by /generate
// (decrements quota) and /webhooks/n-payment (flips to Pro). Single source of
// truth still PG; cache is opportunistic. Saves 1 DB roundtrip per /me/quota.
const QUOTA_CACHE_TTL_MS = 30_000;
const quotaCache = new Map<string, { tier: string; remaining: number; expiresAt: number }>();
function quotaCacheGet(userId: string): { tier: string; remaining: number } | null {
  const e = quotaCache.get(userId);
  if (!e || e.expiresAt < Date.now()) return null;
  return { tier: e.tier, remaining: e.remaining };
}
function quotaCachePut(userId: string, tier: string, remaining: number): void {
  quotaCache.set(userId, { tier, remaining, expiresAt: Date.now() + QUOTA_CACHE_TTL_MS });
}
function quotaCacheInvalidate(userId: string): void {
  quotaCache.delete(userId);
}

// --- /health ---
routes.get('/health', (c) => c.json({ status: 'ok', ts: new Date().toISOString() }));

// --- /api/v1/auth/privy ---
routes.post('/api/v1/auth/privy', async (c) => {
  const { token } = (await c.req.json()) as { token?: string };
  if (!token) throw new WebMCPError('VALIDATION_FAILED', 'token required');
  const verified = await verifyPrivyToken(token);
  const out = await loginPrivy(verified);
  return c.json(out);
});

// --- /auth/cli — handshake page for CLI login flow (Task 10) ---
routes.get('/auth/cli', (c) => {
  const cb = c.req.query('cb') ?? '';
  // Minimal HTML — production portal handles this; this fallback works without portal running.
  return c.html(`<!doctype html><html><body style="font-family:system-ui;max-width:520px;margin:3rem auto">
    <h1>web3-webmcp · CLI login</h1>
    <p>Paste a dev token (format: <code>dev:&lt;privyId&gt;:&lt;wallet-or-email&gt;</code>) or sign in with Privy in the portal first.</p>
    <input id="t" placeholder="dev:user_abc:0x123..." style="width:100%;padding:.5rem"/>
    <button id="b" style="margin-top:.5rem;padding:.5rem 1rem">Submit</button>
    <pre id="o"></pre>
    <script>
      document.getElementById('b').onclick = async () => {
        const r = await fetch('/api/v1/auth/privy', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:document.getElementById('t').value})});
        const j = await r.json();
        if (!r.ok) { document.getElementById('o').textContent = JSON.stringify(j,null,2); return; }
        location.href = '${cb}?token=' + encodeURIComponent(j.token);
      };
    </script>
  </body></html>`);
});

// --- /api/v1/me/quota ---
routes.get('/api/v1/me/quota', requireAuth, async (c) => {
  // v0.2.6 — all features free. Return tier from PG (preserved for analytics)
  // but always advertise `remaining: -1` (unlimited). The cache is no-op now.
  const { sub } = c.var.jwt;
  const cached = quotaCacheGet(sub);
  if (cached) return c.json({ tier: cached.tier, remaining: -1 });
  const r = await pool.query<{ tier: string; quota_remaining: number }>({
    name: 'api_me_quota',
    text: 'select tier, quota_remaining from webmcp.users where id=$1',
    values: [sub],
  });
  if (!r.rowCount) throw new WebMCPError('NOT_FOUND', 'user');
  const u = r.rows[0]!;
  quotaCachePut(sub, u.tier, u.quota_remaining);
  return c.json({ tier: u.tier, remaining: -1 });
});

// --- /api/v1/scan ---
routes.post('/api/v1/scan', requireAuth, async (c) => {
  const { sub } = c.var.jwt;
  rateLimit(sub, 'scan', 100, 24 * 3600 * 1000); // 100/day free
  const { url } = (await c.req.json()) as { url?: string };
  if (!url) throw new WebMCPError('VALIDATION_FAILED', 'url required');
  const result = await scan(url);
  return c.json(result);
});

// --- /api/v1/crawl (v0.3 PRD-A1) ---
// Multi-page crawl. Bounded by maxPages (default 20), maxDepth (default 2),
// maxTokens (default 50K). Persists CrawlResult to webmcp.crawls for idempotent
// /synthesize + /download by runId.
routes.post('/api/v1/crawl', requireAuth, async (c) => {
  if (process.env.FEATURE_V03_CRAWL === 'false') throw new WebMCPError('NOT_FOUND', 'v0.3 crawl disabled');
  const { sub } = c.var.jwt;
  rateLimit(sub, 'crawl', 30, 24 * 3600 * 1000); // 30 crawls/day free; each is heavier than a single scan
  const body = (await c.req.json()) as { url?: string; opts?: CrawlOpts };
  if (!body.url) throw new WebMCPError('VALIDATION_FAILED', 'url required');
  const result = await crawl(body.url, body.opts ?? {});
  await pool
    .query(
      `insert into webmcp.crawls (user_id, run_id, url, pages_count, errors_count, stats_json, pages_json, errors_json, crawled_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (run_id) do nothing`,
      [
        sub,
        result.runId,
        result.url,
        result.pages.length,
        result.errors.length,
        result.stats,
        result.pages,
        result.errors,
        result.crawledAt,
      ],
    )
    .catch((e: unknown) => {
      // Don't fail the request if persistence fails — caller still gets the result.
      console.warn('[crawl] persist failed:', e instanceof Error ? e.message : String(e));
    });
  return c.json(result);
});

// --- /api/v1/generate ---
routes.post('/api/v1/generate', requireAuth, async (c) => {
  const { sub } = c.var.jwt;
  const body = (await c.req.json()) as {
    surface?: Surface;
    name: string;
    description?: string;
    enabledPrimitives?: string[];
    paidPerCall?: number;
    /** v0.2: delivery mode + per-tool monetize map. */
    mode?: DeliveryMode;
    monetize?: Record<string, Monetize>;
    /** v0.2: site URL — used for Mode B hosted_domains.domain. */
    sourceUrl?: string;
    /**
     * v0.2.6+ — site-specific tools extracted by the LLM analyze pass. These
     * carry a `call` template (method + urlTemplate) so the emitted MCP
     * server (or mcp-host) can HTTP-proxy them at runtime instead of
     * returning a stub. Closes the "MCP server returns no-meaning resp" bug.
     */
    genericTools?: import('@webmcp/shared').GenericToolPrimitive[];
  };
  const surface: Surface = body.surface ?? 'portal';
  const mode: DeliveryMode = body.mode ?? 'self-host';
  const remaining = await consumeQuota(sub, surface);
  quotaCacheInvalidate(sub);

  const enabled = new Set(body.enabledPrimitives ?? allPrimitives.map((p) => p.name));
  const subset = allPrimitives.filter((p) => enabled.has(p.name));
  const manifest = buildManifest(subset, {
    serverName: body.name,
    serverDescription: body.description ?? '',
    ...(body.monetize ? { monetize: body.monetize } : {}),
  });
  // v0.2.6 — append site-specific tools to the manifest. Single source of
  // truth: one converter; no per-tool branching elsewhere.
  if (body.sourceUrl) manifest.siteUrl = body.sourceUrl;
  if (body.genericTools?.length) {
    for (const g of body.genericTools) {
      manifest.tools.push({
        name: g.name,
        description: g.description,
        inputSchema: g.inputSchema,
        ...(g.outputSchema ? { outputSchema: g.outputSchema } : {}),
        serverCompatible: true, // HTTP-proxiable when call is present; stub otherwise
        extractedFrom: 'llm-analyze',
        confidence: g.confidence,
        ...(g.call ? { call: g.call } : {}),
        ...(body.monetize?.[g.name] ? { monetize: body.monetize[g.name] } : {}),
      });
    }
  }
  const slug = nanoid(10);
  const r = await pool.query<{ id: string; slug: string }>(
    `insert into webmcp.mcp_servers (user_id, slug, name, description, manifest, paid_per_call)
     values ($1,$2,$3,$4,$5,$6) returning id, slug`,
    [sub, slug, body.name, body.description ?? '', manifest, body.paidPerCall ?? 0],
  );
  const endpoint = `${cfg().mcpHostBase}/${slug}`;
  const handoff = buildHandoff({ manifest, slug, endpoint });

  // Mode B: register hosted domain + return script tag.
  let hostedScriptTag: string | undefined;
  let hostedEndpoint: string | undefined;
  if (mode === 'hosted-proxy') {
    const domain = parseDomain(body.sourceUrl ?? '');
    if (!domain) throw new WebMCPError('VALIDATION_FAILED', 'sourceUrl required for hosted-proxy mode');
    const payTo = pickAnyPayTo(body.monetize);
    const chainId = pickAnyChainId(body.monetize) ?? cfg().chainId;
    await pool.query(
      `insert into webmcp.hosted_domains (owner_user_id, domain, pay_to_address, chain_id, manifest)
       values ($1,$2,$3,$4,$5)
       on conflict (domain) do update set manifest = excluded.manifest, updated_at = now()`,
      [sub, domain, payTo, chainId, manifest],
    );
    hostedEndpoint = `${cfg().mcpHostBase}/h/${domain}`;
    hostedScriptTag = `<script src="${hostedEndpoint}/webmcp.js" defer></script>`;
  }

  return c.json({
    slug: r.rows[0]!.slug,
    mcpId: r.rows[0]!.id,
    shareUrl: endpoint,
    quotaRemaining: remaining,
    mode,
    mcp: handoff,
    ...(hostedScriptTag ? { hostedScriptTag, hostedEndpoint } : {}),
  });
});

function parseDomain(sourceUrl: string): string | null {
  try {
    return new URL(sourceUrl).hostname || null;
  } catch {
    return null;
  }
}
function pickAnyPayTo(m?: Record<string, Monetize>): string {
  if (!m) return '0x0000000000000000000000000000000000000000';
  for (const v of Object.values(m)) if (v.payTo) return v.payTo;
  return '0x0000000000000000000000000000000000000000';
}
function pickAnyChainId(m?: Record<string, Monetize>): number | null {
  if (!m) return null;
  for (const v of Object.values(m)) if (v.chainId) return v.chainId;
  return null;
}

// --- /api/v1/hosted/:domain/register — retroactive register (Pro tier) ---
routes.post('/api/v1/hosted/:domain/register', requireAuth, async (c) => {
  const { sub } = c.var.jwt;
  const domain = c.req.param('domain');
  const body = (await c.req.json()) as { manifest: import('@webmcp/shared').MCPManifest; payTo: string; chainId?: number };
  if (!body.manifest || !body.payTo) throw new WebMCPError('VALIDATION_FAILED', 'manifest + payTo required');
  await pool.query(
    `insert into webmcp.hosted_domains (owner_user_id, domain, pay_to_address, chain_id, manifest)
     values ($1,$2,$3,$4,$5)
     on conflict (domain) do update set manifest = excluded.manifest, pay_to_address = excluded.pay_to_address, updated_at = now()`,
    [sub, domain, body.payTo, body.chainId ?? 8453, body.manifest],
  );
  const hostedEndpoint = `${cfg().mcpHostBase}/h/${domain}`;
  return c.json({ ok: true, hostedEndpoint, scriptTag: `<script src="${hostedEndpoint}/webmcp.js" defer></script>` });
});

// --- /api/v1/mcps/:slug/handoff — re-fetch the connect snippets after the fact ---
routes.get('/api/v1/mcps/:slug/handoff', requireAuth, async (c) => {
  const slug = c.req.param('slug');
  const { sub } = c.var.jwt;
  const r = await pool.query<{ manifest: import('@webmcp/shared').MCPManifest }>(
    `select manifest from webmcp.mcp_servers where slug=$1 and user_id=$2`,
    [slug, sub],
  );
  if (!r.rowCount) throw new WebMCPError('NOT_FOUND', 'mcp');
  const endpoint = `${cfg().mcpHostBase}/${slug}`;
  return c.json(buildHandoff({ manifest: r.rows[0]!.manifest, slug, endpoint }));
});

// --- /api/v1/mcps/:slug — owner-only analytics ---
routes.get('/api/v1/mcps/:slug', requireAuth, async (c) => {
  const slug = c.req.param('slug');
  const { sub } = c.var.jwt;
  const r = await pool.query(
    `select s.id, s.slug, s.name, s.description, s.created_at,
            (select count(*) from webmcp.mcp_calls k where k.mcp_id = s.id) as call_count,
            (select count(*) from webmcp.mcp_calls k where k.mcp_id = s.id and not k.ok) as error_count
       from webmcp.mcp_servers s where s.slug=$1 and s.user_id=$2`,
    [slug, sub],
  );
  if (!r.rowCount) throw new WebMCPError('NOT_FOUND', 'mcp');
  return c.json(r.rows[0]);
});

// --- /api/v1/mcps/:slug/download — v0.2 4-file bundle ZIP ---
routes.get('/api/v1/mcps/:slug/download', requireAuth, async (c) => {
  const slug = c.req.param('slug');
  const { sub } = c.var.jwt;
  const r = await pool.query<{ name: string; description: string; manifest: import('@webmcp/shared').MCPManifest; site_graph_id: string | null }>(
    `select name, description, manifest, site_graph_id from webmcp.mcp_servers where slug=$1 and user_id=$2`,
    [slug, sub],
  );
  if (!r.rowCount) throw new WebMCPError('NOT_FOUND', 'mcp');
  const { manifest, site_graph_id } = r.rows[0]!;
  // Prefer Mode A bundle when downloaded — owner can self-host. Mode B copy is just the script tag.
  const mode: DeliveryMode = c.req.query('mode') === 'hosted-proxy' ? 'hosted-proxy' : 'self-host';
  const domain = c.req.query('domain') ?? undefined;
  const hostedEndpoint = domain ? `${cfg().mcpHostBase}/h/${domain}` : undefined;
  // v0.3: load SiteGraph when present so we emit 7-file bundle.
  let siteGraph: SiteGraph | undefined;
  if (site_graph_id) {
    const sg = await pool.query<{ graph_json: SiteGraph }>(`select graph_json from webmcp.site_graphs where id=$1`, [site_graph_id]);
    if (sg.rowCount) siteGraph = sg.rows[0]!.graph_json;
  }
  const bundle = emitBundle({
    manifest,
    mode,
    ...(domain ? { domain } : {}),
    ...(hostedEndpoint ? { hostedEndpoint } : {}),
    ...(siteGraph ? { siteGraph } : {}),
  });

  const archiver = (await import('archiver')).default;
  const { PassThrough } = await import('node:stream');
  const stream = new PassThrough();
  const zip = archiver('zip', { zlib: { level: 9 } });
  zip.pipe(stream);
  zip.append(bundle.wellKnown, { name: 'public/.well-known/webmcp.json' });
  zip.append(bundle.browserBundle, { name: 'public/webmcp-tools.js' });
  zip.append(bundle.server, { name: 'src/webmcp-server.ts' });
  zip.append(bundle.readme, { name: 'README.md' });
  if (bundle.workflows) zip.append(bundle.workflows, { name: 'public/workflows.json' });
  if (bundle.sitemap) zip.append(bundle.sitemap, { name: 'public/sitemap.json' });
  if (bundle.decisionTree) zip.append(bundle.decisionTree, { name: 'docs/decision-tree.md' });
  if (bundle.agentBriefing) zip.append(bundle.agentBriefing, { name: 'docs/agent-briefing.md' });
  zip.append(
    JSON.stringify(
      {
        name: `webmcp-${slug}`,
        version: '0.1.0',
        type: 'module',
        scripts: { start: 'tsx src/webmcp-server.ts' },
        dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' },
        devDependencies: { tsx: '^4.7.0', typescript: '^5.4.0' },
      },
      null,
      2,
    ),
    { name: 'package.json' },
  );
  void zip.finalize();
  const ts = new Date().toISOString().slice(0, 10);
  const fname = `webmcp-${domain ?? slug}-${ts}.zip`;
  c.header('content-type', 'application/zip');
  c.header('content-disposition', `attachment; filename=${fname}`);
  return c.body(stream as unknown as ReadableStream);
});

// --- /api/v1/synthesize (v0.3 PRD-A2) ---
// Takes a runId from a prior /crawl and returns a SiteGraph (LLM-synthesized
// when LLM_PROVIDER set, fallback otherwise).
routes.post('/api/v1/synthesize', requireAuth, async (c) => {
  if (process.env.FEATURE_V03_CRAWL === 'false') throw new WebMCPError('NOT_FOUND', 'v0.3 synthesize disabled');
  const { sub } = c.var.jwt;
  const body = (await c.req.json()) as { runId?: string; opts?: SynthesizeOpts };
  if (!body.runId) throw new WebMCPError('VALIDATION_FAILED', 'runId required');
  const r = await pool.query<{ url: string; pages_json: unknown; errors_json: unknown; stats_json: unknown; crawled_at: string }>(
    `select url, pages_json, errors_json, stats_json, crawled_at from webmcp.crawls where run_id=$1 and user_id=$2`,
    [body.runId, sub],
  );
  if (!r.rowCount) throw new WebMCPError('NOT_FOUND', 'crawl');
  const row = r.rows[0]!;
  const crawlResult: CrawlResult = {
    url: row.url,
    runId: body.runId,
    pages: row.pages_json as CrawlResult['pages'],
    errors: row.errors_json as string[],
    stats: row.stats_json as CrawlResult['stats'],
    crawledAt: row.crawled_at,
  };
  const graph = await synthesize(crawlResult, body.opts ?? {});
  await pool
    .query(
      `insert into webmcp.site_graphs (user_id, crawl_id, run_id, url, graph_json)
       select $1, c.id, $2, $3, $4::jsonb from webmcp.crawls c where c.run_id = $2
       on conflict (run_id) do update set graph_json = excluded.graph_json`,
      [sub, body.runId, row.url, graph],
    )
    .catch((e: unknown) => console.warn('[synthesize] persist failed:', e instanceof Error ? e.message : String(e)));
  return c.json(graph);
});

// --- /api/v1/scan-crawl-synthesize (v0.3 combined one-shot) ---
routes.post('/api/v1/scan-crawl-synthesize', requireAuth, async (c) => {
  if (process.env.FEATURE_V03_CRAWL === 'false') throw new WebMCPError('NOT_FOUND', 'v0.3 disabled');
  const { sub } = c.var.jwt;
  rateLimit(sub, 'scan-crawl-synthesize', 10, 24 * 3600 * 1000); // 10/day free
  const body = (await c.req.json()) as { url?: string; crawlOpts?: CrawlOpts; synthesizeOpts?: SynthesizeOpts };
  if (!body.url) throw new WebMCPError('VALIDATION_FAILED', 'url required');
  const crawlResult = await crawl(body.url, body.crawlOpts ?? {});
  const graph = await synthesize(crawlResult, body.synthesizeOpts ?? {});
  try {
    const cr = await pool.query<{ id: string }>(
      `insert into webmcp.crawls (user_id, run_id, url, pages_count, errors_count, stats_json, pages_json, errors_json, crawled_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (run_id) do nothing returning id`,
      [sub, crawlResult.runId, crawlResult.url, crawlResult.pages.length, crawlResult.errors.length, crawlResult.stats, crawlResult.pages, crawlResult.errors, crawlResult.crawledAt],
    );
    if (cr.rowCount) {
      await pool.query(
        `insert into webmcp.site_graphs (user_id, crawl_id, run_id, url, graph_json) values ($1,$2,$3,$4,$5)
         on conflict (run_id) do update set graph_json = excluded.graph_json`,
        [sub, cr.rows[0]!.id, crawlResult.runId, crawlResult.url, graph],
      );
    }
  } catch (e) {
    console.warn('[scan-crawl-synthesize] persist failed:', e instanceof Error ? e.message : String(e));
  }
  return c.json({ crawl: crawlResult, graph });
});

// Imported but unused in this file — referenced by SiteGraph type only; export silence.
void ((): SiteGraph | null => null);

routes.post('/api/v1/upgrade/x402', requireAuth, async (c) => {
  const { sub } = c.var.jwt;
  const { treasury, usdc, chainId, proPrice } = cfg();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString(); // 30min
  return c.json({
    treasury,
    asset: usdc,
    chainId,
    amount: proPrice,
    memo: sub,
    expiresAt,
    instructions:
      `Pay exactly ${proPrice} USDC on chain ${chainId} to ${treasury} with memo "${sub}". ` +
      `On confirmation our webhook will flip your tier to Pro for 30 days.`,
  });
});

// --- /api/v1/webhooks/n-payment — HMAC-verified ---
routes.post('/api/v1/webhooks/n-payment', async (c) => {
  const { treasury, npaySecret } = cfg();
  const sig = c.req.header('x-signature') ?? '';
  const raw = await c.req.text();
  const expected = createHmac('sha256', npaySecret).update(raw).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new WebMCPError('FORBIDDEN', 'Bad webhook signature');
  }
  const ev = JSON.parse(raw) as { txHash: string; from: string; to: string; amount: string; memo: string; chainId: number };
  if (ev.to.toLowerCase() !== treasury.toLowerCase()) {
    throw new WebMCPError('VALIDATION_FAILED', 'wrong treasury');
  }
  // Insert subscription + flip tier (idempotent on tx_hash).
  const r = await pool.query<{ user_id: string }>(
    `with s as (
       insert into webmcp.subscriptions (user_id, status, tier, tx_hash, amount_usdc, period_end)
         values ($1, 'active', 'pro', $2, $3, now() + interval '30 days')
         on conflict (tx_hash) do nothing
         returning user_id
     )
     update webmcp.users set tier = 'pro', updated_at = now()
       where id = (select user_id from s)
       returning id as user_id`,
    [ev.memo, ev.txHash, ev.amount],
  );
  // Re-issue JWT with updated tier so the client sees Pro on next refresh.
  const userId = r.rows[0]?.user_id ?? null;
  if (!userId) return c.json({ ok: true, status: 'duplicate' });
  quotaCacheInvalidate(userId);
  const token = issueJWT(rememberJwtSecret(), {
    userId,
    tier: 'pro',
    quotaRemaining: -1,
    ttlSeconds: 7 * 24 * 3600,
  });
  return c.json({ ok: true, userId, token });
});

// --- Error handler — RFC-7807 + 402 with WWW-Authenticate ---
routes.onError((err, c) => {
  const { treasury, chainId, proPrice, portalBase } = cfg();
  const e = isWebMCPError(err)
    ? err
    : new WebMCPError('INTERNAL', err instanceof Error ? err.message : String(err));
  const headers: Record<string, string> = { 'content-type': 'application/problem+json' };
  if (e.code === 'QUOTA_EXHAUSTED' || e.code === 'PAYMENT_REQUIRED') {
    headers['www-authenticate'] = `x402-USDC realm="web3-webmcp", treasury="${treasury}", chainId="${chainId}", amount="${proPrice}"`;
  }
  const body = {
    ...e.toProblem(),
    upgrade_url: e.code === 'QUOTA_EXHAUSTED' ? `${portalBase}/upgrade?ref=api` : undefined,
  };
  return c.json(body, e.status as 402 | 401 | 400 | 500, headers);
});
