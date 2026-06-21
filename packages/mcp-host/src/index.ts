/**
 * MCP host — serves both slug-based MCPs (back-compat with v0.1) and domain-based
 * hosted-proxy MCPs (Mode B, v0.2). All responses go through the honesty wrapper.
 *
 * Routes:
 *   GET  /health
 *   GET  /:slug                                 — v0.1 slug discovery
 *   POST /:slug                                 — v0.1 slug JSON-RPC 2.0
 *   GET  /h/:domain/.well-known/webmcp.json     — v0.2 Mode B discovery
 *   GET  /h/:domain/webmcp.js                   — v0.2 Mode B browser bundle
 *   POST /h/:domain/api/mcp                     — v0.2 Mode B JSON-RPC 2.0 + paidTool ledger
 *
 * Single Hono server. Manifests loaded from Postgres on demand and LRU-cached.
 * Per-domain rate limit (100/min) — same in-memory pattern as apps/api.
 */

import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { serve } from '@hono/node-server';
import pg from 'pg';
import type { MCPManifest } from '@webmcp/shared';
import { wrapHonest } from '@webmcp/shared';

const url = process.env.DATABASE_URL;
const isRemote = !!url && !/(?:localhost|127\.0\.0\.1)/.test(url);
const pool = new pg.Pool({
  connectionString: url,
  ssl: isRemote ? { rejectUnauthorized: false } : false,
  max: 16, // Sprint 4 perf: bumped from 8 — mcp-host is read-heavy
});
const PORT = Number(process.env.MCP_HOST_PORT ?? 3002);

interface CacheEntry<TKey extends string> {
  key: TKey;
  id: string;
  manifest: MCPManifest;
  paidPerCall: number;
  loadedAt: number;
  /** v0.3: pre-rendered agent-guidance artifacts (when site_graph_id present). */
  agentGuidance?: {
    workflows: string;
    decisionTree: string;
    agentBriefing: string;
    sitemap: string;
    etag: string;
  };
}
const CACHE_MAX = 1024; // bumped from 256 for Sprint 4 perf
const CACHE_TTL_MS = 300_000; // bumped from 60s; manifests change rarely
const slugCache = new Map<string, CacheEntry<string>>();
const domainCache = new Map<string, CacheEntry<string>>();

function lruPut<T extends { loadedAt: number }>(map: Map<string, T>, key: string, value: T): void {
  if (map.size >= CACHE_MAX) {
    const first = map.keys().next().value;
    if (first) map.delete(first);
  }
  map.set(key, value);
}

async function loadBySlug(slug: string): Promise<CacheEntry<string> | null> {
  const c = slugCache.get(slug);
  if (c && Date.now() - c.loadedAt < CACHE_TTL_MS) return c;
  const r = await pool.query<{ id: string; manifest: MCPManifest; paid_per_call: string }>({
    name: 'mcp_host_load_by_slug',
    text: `select id, manifest, paid_per_call from webmcp.mcp_servers where slug=$1 and status='active'`,
    values: [slug],
  });
  if (!r.rowCount) return null;
  const row = r.rows[0]!;
  const e: CacheEntry<string> = {
    key: slug,
    id: row.id,
    manifest: row.manifest,
    paidPerCall: Number(row.paid_per_call ?? 0),
    loadedAt: Date.now(),
  };
  lruPut(slugCache, slug, e);
  return e;
}

async function loadByDomain(domain: string): Promise<CacheEntry<string> | null> {
  const c = domainCache.get(domain);
  if (c && Date.now() - c.loadedAt < CACHE_TTL_MS) return c;
  const r = await pool.query<{ id: string; manifest: MCPManifest; site_graph_id: string | null }>({
    name: 'mcp_host_load_by_domain',
    text: `select hd.id, hd.manifest, ms.site_graph_id
       from webmcp.hosted_domains hd
       left join webmcp.mcp_servers ms on ms.user_id = hd.owner_user_id
       where hd.domain=$1 and hd.status='active'
       order by ms.created_at desc nulls last
       limit 1`,
    values: [domain],
  });
  if (!r.rowCount) return null;
  const row = r.rows[0]!;
  const e: CacheEntry<string> = {
    key: domain,
    id: row.id,
    manifest: row.manifest,
    paidPerCall: 0,
    loadedAt: Date.now(),
  };
  // v0.3: pre-render agent-guidance once on cache load — Sprint 4 perf anchor.
  if (row.site_graph_id) {
    const sg = await pool.query<{ graph_json: import('@webmcp/scanner').SiteGraph }>({
      name: 'mcp_host_load_site_graph',
      text: `select graph_json from webmcp.site_graphs where id=$1`,
      values: [row.site_graph_id],
    });
    if (sg.rowCount) {
      const graph = sg.rows[0]!.graph_json;
      const { emitWorkflows, emitDecisionTree, emitAgentBriefing, emitSitemap } = await import('@phamnim/web3-webmcp');
      const workflows = emitWorkflows(graph);
      const decisionTree = emitDecisionTree(graph);
      const agentBriefing = emitAgentBriefing(graph);
      const sitemap = emitSitemap(graph);
      const etag = sha1(workflows + decisionTree + agentBriefing + sitemap);
      e.agentGuidance = { workflows, decisionTree, agentBriefing, sitemap, etag };
    }
  }
  lruPut(domainCache, domain, e);
  return e;
}

function sha1(s: string): string {
  // 12-char etag is plenty for cache-bust granularity.
  let h1 = 0xdeadbeef ^ 0x9e3779b9;
  let h2 = 0x41c6ce57 ^ 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return ((h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')).slice(0, 16);
}

// In-memory rate limiter — same pattern as apps/api/src/routes.ts (do NOT extract; <3 surfaces yet).
const rl = new Map<string, { count: number; resetAt: number }>();
function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const cur = rl.get(key);
  if (!cur || cur.resetAt < now) {
    rl.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (cur.count >= limit) return false;
  cur.count += 1;
  return true;
}

interface JsonRpcReq {
  jsonrpc: '2.0';
  id: number | string | null;
  method: string;
  params?: unknown;
}

const rpcOk = (id: JsonRpcReq['id'], result: unknown) => ({ jsonrpc: '2.0' as const, id, result });
const rpcErr = (id: JsonRpcReq['id'], code: number, message: string) => ({
  jsonrpc: '2.0' as const,
  id,
  error: { code, message },
});

async function handleRpc(entry: CacheEntry<string>, req: JsonRpcReq, opts: { isHosted: boolean }): Promise<unknown> {
  const start = Date.now();
  let toolName = '';
  let ok = true;
  let paidAmount = entry.paidPerCall;
  try {
    if (req.method === 'initialize') {
      return rpcOk(req.id, {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: entry.manifest.name, version: entry.manifest.version },
      });
    }
    if (req.method === 'tools/list') {
      return rpcOk(req.id, {
        tools: entry.manifest.tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    }
    if (req.method === 'tools/call') {
      const params = req.params as { name: string; arguments?: unknown };
      toolName = params.name;
      const tool = entry.manifest.tools.find((t) => t.name === params.name);
      if (!tool) {
        ok = false;
        return rpcErr(req.id, -32601, `Unknown tool: ${params.name}`);
      }
      // Per-tool monetize override (Mode B paid call).
      if (tool.monetize && tool.monetize.priceMicroUsdc > 0) paidAmount = tool.monetize.priceMicroUsdc / 1_000_000;
      // Honesty envelope for the tool result. Browser-only tools always return error envelope.
      const envelope = await wrapHonest(async () => {
        if (!tool.serverCompatible) {
          throw new Error(`${tool.name} requires a browser wallet`);
        }
        // v0.2.6 — when the tool carries an HTTP call template, proxy live to
        // the origin site. urlTemplate placeholders ({var}) are substituted from
        // params.arguments. Single source of truth: callTool().
        if (tool.call) return await callTool(tool, entry.manifest, (params.arguments ?? {}) as Record<string, unknown>);
        return { ok: true, note: 'wire your runtime impl', tool: tool.name, args: params.arguments };
      });
      return rpcOk(req.id, { content: [{ type: 'text', text: JSON.stringify(envelope) }] });
    }
    return rpcErr(req.id, -32601, `Unsupported method: ${req.method}`);
  } catch (e) {
    ok = false;
    return rpcErr(req.id, -32000, e instanceof Error ? e.message : String(e));
  } finally {
    if (toolName) {
      const callRow = await pool
        .query<{ id: string }>(
          `insert into webmcp.mcp_calls (mcp_id, tool_name, ok, latency_ms, paid_amount) values ($1,$2,$3,$4,$5) returning id`,
          [entry.id, toolName, ok, Date.now() - start, paidAmount],
        )
        .catch(() => null);
      if (opts.isHosted && ok && paidAmount > 0 && callRow?.rows[0]) {
        // 90/10 split — single source of truth in webmcp.record_paid_call().
        await pool
          .query(`select * from webmcp.record_paid_call($1, $2, $3)`, [entry.key, paidAmount, callRow.rows[0].id])
          .catch(() => null);
      }
    }
  }
}

const FETCH_TIMEOUT_MS = 10_000;
const FETCH_MAX_BYTES = 1_000_000;

/**
 * v0.2.6 — HTTP proxy for tools whose definition carries a {method,urlTemplate,bodyTemplate?}
 * call object. Resolves urlTemplate against manifest.siteUrl, substitutes {var} from args,
 * executes the request, returns the parsed body. Pure function (DI: fetch is global).
 *
 * Single source of truth: this is also re-implemented inline by emitMCPServer for the
 * downloadable Mode A bundle. The two implementations match; future change requires both.
 */
async function callTool(
  tool: MCPManifest['tools'][number],
  manifest: MCPManifest,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (!tool.call) throw new Error('tool has no call template');
  const base = manifest.siteUrl ?? '';
  const consumed = new Set<string>();
  let path = tool.call.urlTemplate.replace(/\{([^}]+)\}/g, (_, k) => {
    consumed.add(k);
    const v = args[k];
    return v == null ? '' : encodeURIComponent(String(v));
  });
  let url = path.startsWith('http') ? path : (base.replace(/\/$/, '') + (path.startsWith('/') ? path : '/' + path));
  const init: RequestInit = {
    method: tool.call.method,
    headers: { accept: 'application/json' },
  };
  if (tool.call.method === 'GET') {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(args)) {
      if (consumed.has(k) || v == null) continue;
      qs.append(k, String(v));
    }
    const q = qs.toString();
    if (q) url += (url.includes('?') ? '&' : '?') + q;
  } else {
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
    init.body = JSON.stringify({ ...(tool.call.bodyTemplate ?? {}), ...args });
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    const ct = r.headers.get('content-type') ?? '';
    let body: unknown;
    if (ct.includes('application/json')) {
      body = await r.json().catch(() => ({}));
    } else {
      const text = await r.text();
      body = text.length > FETCH_MAX_BYTES ? text.slice(0, FETCH_MAX_BYTES) + '\n...[truncated]' : text;
    }
    if (!r.ok) {
      const preview = typeof body === 'string' ? body.slice(0, 200) : JSON.stringify(body).slice(0, 200);
      throw new Error(`HTTP ${r.status} from ${url}: ${preview}`);
    }
    return body;
  } finally {
    clearTimeout(t);
  }
}

const app = new Hono();
app.use('/*', compress());
app.get('/health', (c) => c.json({ status: 'ok' }));// --- v0.1 slug-based routes (back-compat) -----------------------------------
app.get('/:slug', async (c) => {
  const e = await loadBySlug(c.req.param('slug'));
  if (!e) return c.json({ error: 'not_found' }, 404);
  return c.json({ name: e.manifest.name, version: e.manifest.version, tools: e.manifest.tools.length });
});
app.post('/:slug', async (c) => {
  const slug = c.req.param('slug');
  const e = await loadBySlug(slug);
  if (!e) return c.json({ error: 'not_found' }, 404);
  const body = (await c.req.json()) as JsonRpcReq;
  return c.json(await handleRpc(e, body, { isHosted: false }));
});

// --- v0.2 hosted-proxy routes (Mode B) --------------------------------------
app.get('/h/:domain/.well-known/webmcp.json', async (c) => {
  const domain = c.req.param('domain');
  if (!rateLimit(`m:${domain}`, 100, 60_000)) return c.json({ error: 'rate_limited' }, 429);
  const e = await loadByDomain(domain);
  if (!e) return c.json({ error: 'domain_not_registered' }, 404);
  c.header('cache-control', 'public, max-age=300');
  return c.json(e.manifest);
});
app.get('/h/:domain/webmcp.js', async (c) => {
  const domain = c.req.param('domain');
  const e = await loadByDomain(domain);
  if (!e) return c.text('// domain not registered', 404);
  // Lazy-emit IIFE bundle from the cached manifest to avoid round-tripping to the SDK at runtime.
  const tools = JSON.stringify(e.manifest.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })));
  c.header('content-type', 'application/javascript');
  c.header('cache-control', 'public, max-age=300');
  return c.body(`(function(){var T=${tools};var n=typeof navigator!=='undefined'?navigator:null;if(!n||!n.webMCP||typeof n.webMCP.registerTool!=='function'){console.info('[webmcp] navigator.webMCP missing — load @mcp-b/global polyfill or use Chrome 146+');return;}T.forEach(function(t){n.webMCP.registerTool({name:t.name,description:t.description,inputSchema:t.inputSchema,execute:function(a){return fetch('/h/${domain}/api/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:Date.now(),method:'tools/call',params:{name:t.name,arguments:a}})}).then(function(r){return r.json();}).then(function(j){return j.result&&j.result.content?JSON.parse(j.result.content[0].text):j;});}});});})();`);
});
app.post('/h/:domain/api/mcp', async (c) => {
  const domain = c.req.param('domain');
  if (!rateLimit(`c:${domain}`, 100, 60_000)) return c.json({ error: 'rate_limited' }, 429);
  const e = await loadByDomain(domain);
  if (!e) return c.json({ error: 'domain_not_registered' }, 404);
  const body = (await c.req.json()) as JsonRpcReq;
  return c.json(await handleRpc(e, body, { isHosted: true }));
});

// --- v0.3 agent-guidance routes (Mode B) ------------------------------------
function serveAgentGuidance(c: import('hono').Context, mime: string, key: 'workflows' | 'decisionTree' | 'agentBriefing' | 'sitemap'): Promise<Response> | Response {
  const domain = c.req.param('domain') ?? '';
  if (!domain) return c.text('domain_required', 400);
  if (!rateLimit(`g:${domain}`, 200, 60_000)) return c.json({ error: 'rate_limited' }, 429);
  return loadByDomain(domain).then((e) => {
    if (!e) return c.text('domain_not_registered', 404);
    if (!e.agentGuidance) return c.text('no_site_graph_attached', 404);
    const body = e.agentGuidance[key];
    const etag = `"${e.agentGuidance.etag}-${key}"`;
    if (c.req.header('if-none-match') === etag) {
      c.header('etag', etag);
      return c.body(null, 304);
    }
    c.header('content-type', mime);
    c.header('etag', etag);
    c.header('cache-control', 'public, max-age=300');
    return c.body(body);
  }) as Promise<Response>;
}

app.get('/h/:domain/workflows.json', (c) => serveAgentGuidance(c, 'application/json', 'workflows'));
app.get('/h/:domain/decision-tree.md', (c) => serveAgentGuidance(c, 'text/markdown; charset=utf-8', 'decisionTree'));
app.get('/h/:domain/agent-briefing.md', (c) => serveAgentGuidance(c, 'text/markdown; charset=utf-8', 'agentBriefing'));
app.get('/h/:domain/sitemap.json', (c) => serveAgentGuidance(c, 'application/json', 'sitemap'));

serve({ fetch: app.fetch, port: PORT });
// eslint-disable-next-line no-console
console.log(`[mcp-host] listening on :${PORT} (slug + /h/:domain routes)`);
