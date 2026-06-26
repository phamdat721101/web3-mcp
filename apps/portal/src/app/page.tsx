'use client';

import { useEffect, useState } from 'react';

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001';

/** Decode a JWT's `exp` claim without verifying — purely to expire stale localStorage
 *  sessions before they hit the server. The server still re-verifies signature + exp. */
function decodeJwtExp(token: string): number {
  try {
    const payload = token.split('.')[1];
    if (!payload) return 0;
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown };
    return typeof json.exp === 'number' ? json.exp : 0;
  } catch {
    return 0;
  }
}

/** RFC-7807 problem+json → human-readable detail. Falls back to raw text on parse failure. */
function problemDetail(text: string): string {
  try {
    const j = JSON.parse(text) as { detail?: unknown; title?: unknown };
    if (typeof j.detail === 'string') return j.detail;
    if (typeof j.title === 'string') return j.title;
  } catch {
    /* not JSON */
  }
  return text || 'Request failed';
}

interface GenericTool {
  name: string;
  description: string;
  inputSchema: unknown;
  outputSchema?: unknown;
  semantics: 'read' | 'write' | 'compute';
  call?: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; urlTemplate: string; bodyTemplate?: Record<string, unknown> };
  proposedPrice?: { priceMicroUsdc: number; chainId?: number };
  confidence: number;
  source?: string;
  sourceEvidence?: string;
}

interface Detection {
  primitives: { name: string; detected: boolean; confidence: number; evidence: string[] }[];
  walletAdapter?: string;
  chains: number[];
  durationMs: number;
  /** v0.2.5+ — site-specific tools the LLM extracted from DOM + bundles. */
  genericTools?: GenericTool[];
}

interface Auth {
  token: string;
  user: { id: string; tier: string; quotaRemaining: number };
}

export default function Page() {
  const [auth, setAuth] = useState<Auth | null>(null);
  const [step, setStep] = useState(1);
  const [url, setUrl] = useState('https://app.uniswap.org');
  const [detection, setDetection] = useState<Detection | null>(null);
  const [enabled, setEnabled] = useState<Set<string>>(new Set());
  /** v0.2.6+ — selected genericTools (site-specific LLM-extracted tools). */
  const [enabledGeneric, setEnabledGeneric] = useState<Set<string>>(new Set());
  const [name, setName] = useState('My dApp MCP');
  const [description, setDescription] = useState('');
  const [paid, setPaid] = useState(false);
  // v0.2: delivery mode + per-tool price (micro-USDC) + payTo
  const [mode, setMode] = useState<'self-host' | 'hosted-proxy'>('self-host');
  const [payTo, setPayTo] = useState('0x0000000000000000000000000000000000000000');
  const [toolPrices, setToolPrices] = useState<Record<string, number>>({});
  const [result, setResult] = useState<{
    slug: string;
    shareUrl: string;
    quotaRemaining: number;
    mode?: 'self-host' | 'hosted-proxy';
    hostedScriptTag?: string;
    hostedEndpoint?: string;
    mcp?: {
      name: string;
      description: string;
      toolCount: number;
      endpoint: string;
      transport: string;
      protocol: string;
      configs: Array<{
        key: string;
        label: string;
        filePath: string;
        docsUrl: string;
        snippet: string;
        language: string;
      }>;
      tutorial: string;
    };
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Hydrate auth from localStorage — purge if signature TTL has already elapsed
  // so we never paint a "logged in" header for a dead token.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const t = window.localStorage.getItem('webmcp_auth');
    if (!t) return;
    try {
      const parsed = JSON.parse(t) as Auth;
      if (decodeJwtExp(parsed.token) > Math.floor(Date.now() / 1000)) {
        setAuth(parsed);
      } else {
        window.localStorage.removeItem('webmcp_auth');
        setError('Your session expired. Please sign in again.');
      }
    } catch {
      window.localStorage.removeItem('webmcp_auth');
    }
  }, []);
  useEffect(() => {
    if (auth) window.localStorage.setItem('webmcp_auth', JSON.stringify(auth));
  }, [auth]);

  /**
   * Single source of truth for API calls — handles auth header, 401 auto-logout,
   * and RFC-7807 error parsing. Replaces three near-identical fetch sites.
   * Per AGENTS.md: no per-handler duplication of try/catch + parse + error-shape.
   */
  async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...((init.headers as Record<string, string>) ?? {}),
    };
    if (auth) headers.authorization = `Bearer ${auth.token}`;
    const r = await fetch(`${API}${path}`, { ...init, headers });
    if (r.status === 401) {
      // Stale or revoked token — clear and bounce back to the sign-in screen.
      window.localStorage.removeItem('webmcp_auth');
      setAuth(null);
      throw new Error('Your session expired. Please sign in again.');
    }
    if (!r.ok) throw new Error(problemDetail(await r.text()));
    return (await r.json()) as T;
  }

  async function devLogin() {
    setError(null);
    // Random privy-id; no wallet hint. The server accepts `dev:<id>` without
    // a wallet, which keeps `users.wallet_address` NULL — and NULLs never
    // violate the `users_wallet_address_key` UNIQUE constraint, so fresh
    // dev logins are collision-free by construction. Production uses Privy.
    const id = `user_${Math.random().toString(36).slice(2, 10)}`;
    try {
      const a = await api<Auth>('/api/v1/auth/privy', {
        method: 'POST',
        body: JSON.stringify({ token: `dev:${id}` }),
      });
      setAuth(a);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'login failed');
    }
  }

  async function runScan() {
    if (!auth) return;
    setBusy(true);
    setError(null);
    try {
      const j = await api<Detection>('/api/v1/scan', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      setDetection(j);
      setEnabled(new Set(j.primitives.filter((p) => p.detected).map((p) => p.name)));
      // v0.2.6 — auto-enable all LLM-extracted tools so the bundle is useful
      // out of the box. User can untick what they don't want.
      setEnabledGeneric(new Set((j.genericTools ?? []).map((t) => t.name)));
      setStep(2);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function generate() {
    if (!auth) return;
    setBusy(true);
    setError(null);
    try {
      // Build per-tool monetize map from toolPrices state
      const monetize: Record<string, { priceMicroUsdc: number; payTo: string; chainId?: number }> = {};
      for (const [toolName, priceMicroUsdc] of Object.entries(toolPrices)) {
        if (priceMicroUsdc > 0) monetize[toolName] = { priceMicroUsdc, payTo, chainId: 8453 };
      }
      // v0.2.6: quota is unlimited (`consumeQuota` never throws) so we route
      // /generate through the same single `api()` helper as the rest. If a
      // future product decision re-enables quota gating, the 402 path will
      // surface via RFC-7807 .detail in the error UI — no per-handler branch.
      const j = await api<{
        slug: string;
        shareUrl: string;
        quotaRemaining: number;
        mode?: 'self-host' | 'hosted-proxy';
        hostedScriptTag?: string;
        hostedEndpoint?: string;
      }>('/api/v1/generate', {
        method: 'POST',
        body: JSON.stringify({
          surface: 'portal',
          name,
          description,
          enabledPrimitives: [...enabled],
          paidPerCall: paid ? 0.001 : 0,
          mode,
          monetize: Object.keys(monetize).length > 0 ? monetize : undefined,
          sourceUrl: url,
          // v0.2.6 — site-specific tools the user enabled in step 2.
          genericTools: (detection?.genericTools ?? []).filter((t) => enabledGeneric.has(t.name)),
        }),
      });
      setResult(j);
      setAuth({ ...auth, user: { ...auth.user, quotaRemaining: j.quotaRemaining } });
      setStep(4);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!auth) {
    return (
      <main className="max-w-xl mx-auto p-8 mt-16 bg-white rounded-xl shadow">
        <h1 className="text-2xl font-semibold mb-2">web3-webmcp · portal</h1>
        <p className="text-slate-600 mb-6">3 free MCPs for life. No credit card.</p>
        <button onClick={devLogin} className="px-4 py-2 rounded bg-sky-600 text-white">
          Sign in (dev)
        </button>
        {error && <p className="text-red-600 mt-3">{error}</p>}
        <p className="text-xs text-slate-500 mt-6">
          Production uses Privy (wallet + email magic-link). Set <code>NEXT_PUBLIC_PRIVY_APP_ID</code> for the
          full Privy modal.
        </p>
      </main>
    );
  }

  return (
    <main className="max-w-3xl mx-auto p-8">
      <header className="flex justify-between items-center mb-8">
        <h1 className="text-xl font-semibold">web3-webmcp portal</h1>
        <div className="text-sm text-slate-600">
          {auth.user.id.slice(0, 14)}… · tier=
          <strong>{auth.user.tier}</strong> · quota=
          <strong>{auth.user.quotaRemaining < 0 ? '∞' : auth.user.quotaRemaining}</strong>
        </div>
      </header>

      <div className="flex gap-2 mb-6 text-xs">
        {['1. URL', '2. Detect', '3. Configure', '4. Share'].map((label, i) => (
          <span key={label} className={`px-2 py-1 rounded ${step > i ? 'bg-emerald-100 text-emerald-800' : step === i + 1 ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-500'}`}>
            {label}
          </span>
        ))}
      </div>

      {step === 1 && (
        <section className="bg-white rounded-lg p-6 shadow">
          <label className="block text-sm font-medium mb-2">Paste your dApp URL</label>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="w-full p-2 border rounded"
            placeholder="https://app.uniswap.org"
          />
          <button
            disabled={busy}
            onClick={runScan}
            className="mt-4 px-4 py-2 bg-sky-600 text-white rounded disabled:opacity-50"
          >
            {busy ? 'Scanning…' : 'Scan dApp'}
          </button>
        </section>
      )}

      {step === 2 && detection && (
        <section className="bg-white rounded-lg p-6 shadow">
          <h2 className="font-semibold mb-2">Detection results · {detection.durationMs}ms</h2>
          <p className="text-sm text-slate-600 mb-3">
            Adapter: <strong>{detection.walletAdapter}</strong> · Chains: {detection.chains.join(', ') || '—'}
          </p>
          <ul className="divide-y">
            {detection.primitives.map((p) => (
              <li key={p.name} className="py-2 flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={enabled.has(p.name)}
                  onChange={(e) => {
                    const next = new Set(enabled);
                    if (e.target.checked) next.add(p.name);
                    else next.delete(p.name);
                    setEnabled(next);
                  }}
                />
                <code className="text-sm">{p.name}</code>
                <span className={`text-xs ${p.detected ? 'text-emerald-600' : 'text-slate-400'}`}>
                  {(p.confidence * 100).toFixed(0)}%
                </span>
              </li>
            ))}
          </ul>

          {/* v0.2.6 — Site-specific tools the LLM extracted from the page.
              Each carries a `call` template (method + urlTemplate) so the
              emitted MCP server can HTTP-proxy it at runtime instead of
              returning a stub. Closes the "MCP returns no-meaning resp" bug. */}
          {detection.genericTools && detection.genericTools.length > 0 && (
            <div className="mt-6 border-t pt-4">
              <h3 className="font-semibold mb-2">
                Site tools detected · {detection.genericTools.length}
              </h3>
              <p className="text-xs text-slate-500 mb-3">
                Tools the LLM extracted from the page's actual structure (forms, buttons, links, tables, JSON-LD,
                JS bundles). Provenance-validated. Tools with an HTTP <code>call</code> template will be live-proxied
                by the deployed MCP server.
              </p>
              <ul className="divide-y">
                {detection.genericTools.map((t) => (
                  <li key={t.name} className="py-2 flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={enabledGeneric.has(t.name)}
                      onChange={(e) => {
                        const next = new Set(enabledGeneric);
                        if (e.target.checked) next.add(t.name);
                        else next.delete(t.name);
                        setEnabledGeneric(next);
                      }}
                      className="mt-1"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <code className="text-sm font-medium">{t.name}</code>
                        <span className="text-xs px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                          {t.semantics}
                        </span>
                        {t.source && (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-sky-50 text-sky-700">
                            {t.source}
                          </span>
                        )}
                        <span className="text-xs text-slate-500">
                          {(t.confidence * 100).toFixed(0)}%
                        </span>
                        {t.call && (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">
                            {t.call.method} {t.call.urlTemplate}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5 break-words">{t.description}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-4 flex gap-2">
            <button onClick={() => setStep(1)} className="px-3 py-2 border rounded">
              ← Back
            </button>
            <button onClick={() => setStep(3)} className="px-4 py-2 bg-sky-600 text-white rounded">
              Continue ({enabled.size + enabledGeneric.size} enabled) →
            </button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="bg-white rounded-lg p-6 shadow space-y-3">
          <label className="block text-sm font-medium">Server name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} className="w-full p-2 border rounded" />
          <label className="block text-sm font-medium">Description</label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full p-2 border rounded"
            rows={3}
          />

          {/* Mode A vs B picker */}
          <fieldset className="border rounded p-3 space-y-2">
            <legend className="text-sm font-medium px-1">Delivery mode</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="mode" checked={mode === 'self-host'} onChange={() => setMode('self-host')} className="mt-1" />
              <span>
                <strong>Mode A — Self-host.</strong> Download a 4-file ZIP, deploy <code>webmcp-server.ts</code> yourself, run <code>npx web3-webmcp sign</code>. <strong>100% revenue</strong> stays with you.
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="mode" checked={mode === 'hosted-proxy'} onChange={() => setMode('hosted-proxy')} className="mt-1" />
              <span>
                <strong>Mode B — Hosted proxy.</strong> Paste 1 line in your <code>&lt;head&gt;</code>. We host on{' '}
                <code>mcp-host.phamnim.dev</code>. <strong>90/10 split</strong> (10% covers infrastructure, weekly batch payouts).
              </span>
            </label>
          </fieldset>

          {/* MonetizePanel — per-tool USDC pricing */}
          <fieldset className="border rounded p-3 space-y-2">
            <legend className="text-sm font-medium px-1">Per-tool pricing (USDC)</legend>
            <p className="text-xs text-slate-500">Set 0 for free read-only tools. Recommended: $0.001-0.01 for write/compute, 0 for read.</p>
            <label className="block text-xs font-medium">payTo address (your wallet, all paid tools route here)</label>
            <input
              value={payTo}
              onChange={(e) => setPayTo(e.target.value)}
              className="w-full p-2 border rounded text-xs font-mono"
              placeholder="0x..."
            />
            <div className="max-h-48 overflow-y-auto divide-y">
              {[...enabled].map((toolName) => (
                <div key={toolName} className="py-1 flex items-center gap-2 text-sm">
                  <code className="flex-1 truncate">{toolName}</code>
                  <select
                    value={toolPrices[toolName] ?? 0}
                    onChange={(e) => setToolPrices({ ...toolPrices, [toolName]: Number(e.target.value) })}
                    className="text-xs border rounded p-1"
                  >
                    <option value={0}>free</option>
                    <option value={1000}>$0.001</option>
                    <option value={10_000}>$0.01</option>
                    <option value={100_000}>$0.10</option>
                    <option value={1_000_000}>$1.00</option>
                  </select>
                </div>
              ))}
            </div>
          </fieldset>

          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} />
            Charge AI agents per call (legacy x402-USDC, $0.001 — 70% to you, retained for v0.1 compat)
          </label>
          <div className="flex gap-2">
            <button onClick={() => setStep(2)} className="px-3 py-2 border rounded">
              ← Back
            </button>
            <button
              disabled={busy}
              onClick={generate}
              className="px-4 py-2 bg-emerald-600 text-white rounded disabled:opacity-50"
            >
              {busy ? 'Generating…' : `Generate (${mode === 'self-host' ? 'Mode A' : 'Mode B'}) →`}
            </button>
          </div>
        </section>
      )}

      {step === 4 && result && (
        <section className="bg-white rounded-lg p-6 shadow space-y-4">
          <div>
            <h2 className="font-semibold text-lg">✓ MCP generated</h2>
            {result.mcp && (
              <p className="text-sm text-slate-600">
                {result.mcp.toolCount} tools · {result.mcp.protocol} · {result.mcp.transport} · mode={result.mode ?? 'self-host'}
              </p>
            )}
          </div>

          {/* Mode B: 1-line script tag */}
          {result.mode === 'hosted-proxy' && result.hostedScriptTag && (
            <div className="border-2 border-emerald-300 rounded p-4 bg-emerald-50">
              <p className="text-sm font-medium mb-1">Mode B — paste this 1 line into your site&apos;s <code>&lt;head&gt;</code></p>
              <div className="flex gap-2">
                <code className="block flex-1 p-3 bg-white rounded break-all text-xs font-mono">
                  {result.hostedScriptTag}
                </code>
                <button
                  onClick={() => navigator.clipboard.writeText(result.hostedScriptTag!)}
                  className="px-3 py-2 border rounded text-sm"
                >
                  Copy
                </button>
              </div>
              <p className="text-xs text-slate-600 mt-2">
                Live at <code>{result.hostedEndpoint}/.well-known/webmcp.json</code>. 90% USDC of every paid call routes to your <code>payTo</code>; 10% covers infrastructure.
              </p>
            </div>
          )}

          {/* Mode A: download + sign hint */}
          {result.mode !== 'hosted-proxy' && (
            <div className="border-2 border-sky-300 rounded p-4 bg-sky-50">
              <p className="text-sm font-medium mb-1">Mode A — download bundle + sign your manifest</p>
              <ol className="text-xs space-y-1 list-decimal list-inside">
                <li>Click <strong>Download zip</strong> (4 files: <code>.well-known/webmcp.json</code> + <code>webmcp-tools.js</code> + <code>webmcp-server.ts</code> + <code>README.md</code>).</li>
                <li>Deploy <code>webmcp-server.ts</code> to your stack (Vercel / CF Workers / Node / Bun / Deno).</li>
                <li>Sign + publish DNS-TXT:
                  <div className="mt-1 flex gap-2">
                    <code className="flex-1 p-2 bg-white rounded text-xs font-mono">npx web3-webmcp sign your-domain.com</code>
                    <button
                      onClick={() => navigator.clipboard.writeText('npx web3-webmcp sign your-domain.com')}
                      className="px-2 border rounded text-xs"
                    >
                      Copy
                    </button>
                  </div>
                </li>
                <li>Verify: <code>npx web3-webmcp verify your-domain.com</code></li>
              </ol>
              <p className="text-xs text-slate-600 mt-2">100% USDC of every paid tool call flows to your <code>payTo</code>. No platform fee.</p>
            </div>
          )}

          <div>
            <p className="text-sm font-medium mb-1">Endpoint</p>
            <div className="flex gap-2">
              <code className="block flex-1 p-3 bg-slate-100 rounded break-all text-xs">
                {result.shareUrl}
              </code>
              <button
                onClick={() => navigator.clipboard.writeText(result.shareUrl)}
                className="px-3 py-2 border rounded text-sm"
              >
                Copy
              </button>
            </div>
          </div>

          {result.mcp && <HostConfigPicker configs={result.mcp.configs} />}

          {result.mcp && (
            <details className="border rounded">
              <summary className="cursor-pointer p-3 bg-slate-50 font-medium text-sm">
                📖 Full tutorial (markdown)
              </summary>
              <pre className="p-4 text-xs whitespace-pre-wrap overflow-x-auto bg-slate-900 text-slate-100 max-h-96">
                {result.mcp.tutorial}
              </pre>
            </details>
          )}

          <div className="flex gap-2 pt-2">
            <a
              href={`${API}/api/v1/mcps/${result.slug}/download?mode=${result.mode ?? 'self-host'}${url ? `&domain=${new URL(url).hostname}` : ''}`}
              className="px-4 py-2 border rounded text-sm"
            >
              Download zip (4 files)
            </a>
            <button
              onClick={() => {
                setStep(1);
                setResult(null);
                setDetection(null);
              }}
              className="px-4 py-2 bg-sky-600 text-white rounded"
            >
              Generate another
            </button>
          </div>
        </section>
      )}

      {error && <p className="text-red-600 mt-4 text-sm">{error}</p>}
    </main>
  );
}

interface ConfigBlock {
  key: string;
  label: string;
  filePath: string;
  docsUrl: string;
  snippet: string;
  language: string;
}

function HostConfigPicker({ configs }: { configs: ConfigBlock[] }) {
  const [active, setActive] = useState(configs[0]?.key ?? '');
  const cur = configs.find((c) => c.key === active) ?? configs[0];
  if (!cur) return null;
  return (
    <div className="border rounded">
      <div className="flex flex-wrap gap-1 p-2 bg-slate-50 border-b">
        {configs.map((c) => (
          <button
            key={c.key}
            onClick={() => setActive(c.key)}
            className={`px-2 py-1 text-xs rounded ${
              c.key === active ? 'bg-sky-600 text-white' : 'bg-white border'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <div className="p-3 space-y-2">
        <div className="text-xs text-slate-600">
          Paste into <code className="px-1 bg-slate-100 rounded">{cur.filePath}</code> ·{' '}
          <a href={cur.docsUrl} target="_blank" rel="noreferrer" className="text-sky-600 underline">
            docs
          </a>
        </div>
        <div className="relative">
          <pre className="p-3 bg-slate-900 text-slate-100 rounded text-xs overflow-x-auto">
            {cur.snippet}
          </pre>
          <button
            onClick={() => navigator.clipboard.writeText(cur.snippet)}
            className="absolute top-2 right-2 px-2 py-1 bg-slate-700 text-white text-xs rounded"
          >
            Copy
          </button>
        </div>
      </div>
    </div>
  );
}
