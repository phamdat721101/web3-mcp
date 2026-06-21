#!/usr/bin/env node
/**
 * web3-webmcp CLI — single file, < 250 LOC.
 * Subcommands: login | whoami | quota | emit-mcp | upgrade.
 * Persists JWT to ~/.webmcp/auth.json (mode 0600).
 */

import { Command } from 'commander';
import open from 'open';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { allPrimitives, buildManifest, emitMCPServer } from '@phamnim/web3-webmcp';

const AUTH_DIR = join(homedir(), '.webmcp');
const AUTH_FILE = join(AUTH_DIR, 'auth.json');
const API_BASE = process.env.API_BASE_URL ?? 'http://localhost:3001';
/**
 * Portal base — where the user-facing /upgrade page lives. Distinct from
 * API_BASE because the API server has no /upgrade page (Hono backend); the
 * page is served by Next.js in apps/portal. Override via NEXT_PUBLIC_PORTAL_BASE_URL.
 */
const PORTAL_BASE = process.env.NEXT_PUBLIC_PORTAL_BASE_URL ?? 'http://localhost:3000';

/** Derive {publicKeyHex, privateKeyPem} from a PKCS8 ed25519 PEM blob. */
function loadKeypairFromPem(privateKeyPem: string): { publicKeyHex: string; privateKeyPem: string } {
  // node:crypto is heavy to import at module scope; lazy require keeps CLI cold-start fast.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createPrivateKey, createPublicKey } = require('node:crypto') as typeof import('node:crypto');
  const priv = createPrivateKey(privateKeyPem);
  const pub = createPublicKey(priv).export({ type: 'spki', format: 'der' }) as Buffer;
  return { publicKeyHex: pub.subarray(pub.length - 32).toString('hex'), privateKeyPem };
}

interface AuthFile {
  token: string;
  userId: string;
  tier: 'free' | 'pro' | 'team' | 'enterprise';
  quotaRemaining: number;
  expiresAt: string;
}

function readAuth(): AuthFile | null {
  if (!existsSync(AUTH_FILE)) return null;
  try {
    return JSON.parse(readFileSync(AUTH_FILE, 'utf8')) as AuthFile;
  } catch {
    return null;
  }
}

function writeAuth(a: AuthFile): void {
  mkdirSync(AUTH_DIR, { recursive: true });
  writeFileSync(AUTH_FILE, JSON.stringify(a, null, 2));
  try {
    chmodSync(AUTH_FILE, 0o600);
  } catch {
    /* windows: ignore */
  }
}

async function callApi<T = unknown>(
  path: string,
  init: RequestInit = {},
  needAuth = true,
): Promise<T> {
  const auth = readAuth();
  const headers: Record<string, string> = { 'content-type': 'application/json', ...((init.headers as Record<string, string>) ?? {}) };
  if (needAuth) {
    if (!auth) throw new Error('Not logged in. Run `web3-webmcp login` first.');
    headers.authorization = `Bearer ${auth.token}`;
  }
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (res.status === 402) {
    const wwwAuth = res.headers.get('www-authenticate') ?? '';
    const body = (await res.json()) as { upgrade_url?: string; detail?: string };
    console.error(`\n[402] Quota exhausted: ${body.detail ?? ''}`);
    console.error(`Upgrade: ${body.upgrade_url ?? wwwAuth}\n`);
    process.exit(2);
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`API ${res.status} ${path}: ${text}`);
  }
  return (await res.json()) as T;
}

function loginFlow(): Promise<AuthFile> {
  return new Promise((resolve, reject) => {
    const port = 53682; // fixed; callback URL is registered with portal
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://localhost:${port}`);
      if (url.pathname !== '/cb') {
        res.writeHead(404).end();
        return;
      }
      const token = url.searchParams.get('token');
      if (!token) {
        res.writeHead(400).end('missing token');
        reject(new Error('No token in callback'));
        server.close();
        return;
      }
      // Decode payload (just the base64url middle; api also returns user info via /me/quota)
      const parts = token.split('.');
      const part1 = parts[1];
      if (!part1) {
        res.writeHead(400).end('bad token');
        return;
      }
      const payload = JSON.parse(Buffer.from(part1, 'base64url').toString('utf8')) as {
        sub: string;
        tier: AuthFile['tier'];
        quotaRemaining: number;
        exp: number;
      };
      const auth: AuthFile = {
        token,
        userId: payload.sub,
        tier: payload.tier,
        quotaRemaining: payload.quotaRemaining,
        expiresAt: new Date(payload.exp * 1000).toISOString(),
      };
      writeAuth(auth);
      res.writeHead(200, { 'content-type': 'text/html' }).end(
        `<h1>✓ Authenticated</h1><p>Return to your terminal. (You can close this tab.)</p>`,
      );
      server.close();
      resolve(auth);
    });
    server.listen(port, () => {
      const url = `${API_BASE.replace(/\/api\/?$/, '')}/auth/cli?cb=http://localhost:${port}/cb`;
      console.log(`Opening browser: ${url}\n(If browser doesn't open, paste the URL manually.)`);
      open(url).catch(() => undefined);
    });
  });
}

const program = new Command();
program.name('web3-webmcp').description('CLI for @phamnim/web3-webmcp').version('0.1.0-alpha.1');

program
  .command('login')
  .description('Sign in via the portal (opens browser)')
  .action(async () => {
    const auth = await loginFlow();
    console.log(`✓ Authenticated as ${auth.userId} · tier=${auth.tier} · quota=${auth.quotaRemaining}`);
  });

program
  .command('whoami')
  .description('Print the currently logged-in user')
  .action(() => {
    const a = readAuth();
    if (!a) return console.log('Not logged in.');
    console.log(`${a.userId} · tier=${a.tier} · expires=${a.expiresAt}`);
  });

program
  .command('quota')
  .description('Print current quota (live from API)')
  .action(async () => {
    const q = await callApi<{ tier: string; remaining: number }>('/api/v1/me/quota');
    console.log(`tier=${q.tier} · remaining=${q.remaining}`);
  });

program
  .command('upgrade')
  .description('Open the x402-USDC upgrade flow in the browser')
  .action(async () => {
    const url = `${PORTAL_BASE}/upgrade?ref=cli`;
    console.log(`Opening ${url}`);
    await open(url).catch(() => undefined);
  });

program
  .command('crawl <url>')
  .description('Multi-page crawl (v0.3): sitemap-aware + robots-respecting + bounded')
  .option('-o, --output <path>', 'Write CrawlResult JSON to <path>')
  .option('--max-pages <n>', 'Max pages to crawl', (v) => Number(v), 20)
  .option('--max-depth <n>', 'Max BFS depth from root', (v) => Number(v), 2)
  .option('--max-tokens <n>', 'Max LLM tokens budget', (v) => Number(v), 50_000)
  .action(async (url: string, opts: { output?: string; maxPages: number; maxDepth: number; maxTokens: number }) => {
    const result = await callApi<{ runId: string; pages: unknown[]; errors: string[]; stats: Record<string, unknown> }>(
      '/api/v1/crawl',
      {
        method: 'POST',
        body: JSON.stringify({
          url,
          opts: { maxPages: opts.maxPages, maxDepth: opts.maxDepth, maxTokens: opts.maxTokens },
        }),
      },
    );
    console.log(`runId    = ${result.runId}`);
    console.log(`pages    = ${result.pages.length}`);
    console.log(`errors   = ${result.errors.length}`);
    console.log(`stats    = ${JSON.stringify(result.stats)}`);
    if (opts.output) {
      writeFileSync(opts.output, JSON.stringify(result, null, 2));
      console.error(`✓ Wrote ${opts.output}`);
    }
  });

program
  .command('synthesize <runId>')
  .description('Synthesize a SiteGraph from a prior crawl runId (v0.3)')
  .option('-o, --output <path>', 'Write SiteGraph JSON to <path>')
  .action(async (runId: string, opts: { output?: string }) => {
    const sg = await callApi<{ url: string; tools: unknown[]; workflows: unknown[]; decisions: unknown[]; briefing: string; stats: Record<string, unknown> }>(
      '/api/v1/synthesize',
      { method: 'POST', body: JSON.stringify({ runId }) },
    );
    console.log(`url        = ${sg.url}`);
    console.log(`tools      = ${sg.tools.length}`);
    console.log(`workflows  = ${sg.workflows.length}`);
    console.log(`decisions  = ${sg.decisions.length}`);
    console.log(`briefing   = ${sg.briefing.length} chars`);
    console.log(`stats      = ${JSON.stringify(sg.stats)}`);
    if (opts.output) {
      writeFileSync(opts.output, JSON.stringify(sg, null, 2));
      console.error(`✓ Wrote ${opts.output}`);
    }
  });

program
  .command('scan-crawl-synthesize <url>')
  .description('One-shot v0.3: scan + crawl + synthesize into a SiteGraph')
  .option('-o, --output <path>', 'Write {crawl, graph} JSON to <path>')
  .option('--max-pages <n>', 'Max pages to crawl', (v) => Number(v), 20)
  .option('--max-depth <n>', 'Max BFS depth from root', (v) => Number(v), 2)
  .action(async (url: string, opts: { output?: string; maxPages: number; maxDepth: number }) => {
    const result = await callApi<{ crawl: { runId: string; pages: unknown[] }; graph: { tools: unknown[]; workflows: unknown[]; decisions: unknown[]; briefing: string } }>(
      '/api/v1/scan-crawl-synthesize',
      {
        method: 'POST',
        body: JSON.stringify({ url, crawlOpts: { maxPages: opts.maxPages, maxDepth: opts.maxDepth } }),
      },
    );
    console.log(`runId      = ${result.crawl.runId}`);
    console.log(`pages      = ${result.crawl.pages.length}`);
    console.log(`tools      = ${result.graph.tools.length}`);
    console.log(`workflows  = ${result.graph.workflows.length}`);
    console.log(`decisions  = ${result.graph.decisions.length}`);
    console.log(`briefing   = ${result.graph.briefing.length} chars`);
    if (opts.output) {
      writeFileSync(opts.output, JSON.stringify(result, null, 2));
      console.error(`✓ Wrote ${opts.output}`);
    }
  });

program
  .command('emit-mcp')
  .description('Emit a Node MCP server source from the bundled 15-primitive catalog')
  .option('-o, --output <path>', 'Output .ts path (defaults to stdout)')
  .option('-n, --name <name>', 'MCP server name', 'web3-webmcp-server')
  .action((opts: { output?: string; name: string }) => {
    const manifest = buildManifest(allPrimitives, {
      serverName: opts.name,
      serverDescription: 'Auto-emitted from @phamnim/web3-webmcp catalog',
    });
    const src = emitMCPServer(manifest);
    if (opts.output) {
      writeFileSync(opts.output, src);
      console.error(`✓ Wrote ${opts.output} (${src.length} bytes, ${manifest.tools.length} tools)`);
    } else {
      process.stdout.write(src);
    }
  });

program
  .command('sign <domain>')
  .description('Generate ed25519 keypair + sign .well-known/webmcp.json + print DNS-TXT record')
  .option('-m, --manifest <path>', 'Path to manifest JSON (default: ./public/.well-known/webmcp.json)')
  .option('-k, --key <path>', 'Reuse an existing PKCS8 PEM private key instead of generating one')
  .action(async (domain: string, opts: { manifest?: string; key?: string }) => {
    const { generateKeypair, signManifest, formatDnsTxt, canonicalManifest } = await import('@webmcp/shared');
    const manifestPath = opts.manifest ?? 'public/.well-known/webmcp.json';
    if (!existsSync(manifestPath)) {
      console.error(`Manifest not found at ${manifestPath}. Pass --manifest <path>.`);
      process.exit(1);
    }
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    const kp = opts.key
      ? loadKeypairFromPem(readFileSync(opts.key, 'utf8'))
      : generateKeypair();
    const sig = signManifest(raw, kp.privateKeyPem);
    const signed = { ...raw, signature: sig, pubkey: kp.publicKeyHex };
    writeFileSync(manifestPath, JSON.stringify(signed, null, 2));
    void canonicalManifest; // imported for side-effect of public surface
    console.log(`\n✓ Signed ${manifestPath}`);
    console.log(`  pubkey:    ${kp.publicKeyHex}`);
    console.log(`  signature: ${sig.slice(0, 32)}…`);
    console.log(`\nAdd this DNS-TXT record to your domain:\n`);
    console.log(`  ${formatDnsTxt(domain, kp.publicKeyHex)}\n`);
    if (!opts.key) {
      const keyPath = `.webmcp-${domain}.key.pem`;
      writeFileSync(keyPath, kp.privateKeyPem);
      try {
        chmodSync(keyPath, 0o600);
      } catch {
        /* windows */
      }
      console.log(`Private key written to ${keyPath} (mode 0600). Store in your secrets manager.`);
      console.log(`Reuse on next sign with:  npx web3-webmcp sign ${domain} --key ${keyPath}\n`);
    }
  });

program
  .command('verify <domain>')
  .description('Resolve _webmcp.<domain> DNS-TXT, fetch manifest, verify ed25519 signature')
  .option('-u, --url <url>', 'Manifest URL (default: https://<domain>/.well-known/webmcp.json)')
  .action(async (domain: string, opts: { url?: string }) => {
    const { resolveWebMCPPubkey, verifyManifest } = await import('@webmcp/shared');
    const pubkey = await resolveWebMCPPubkey(domain);
    if (!pubkey) {
      console.error(`✗ No DNS-TXT _webmcp.${domain} found`);
      process.exit(1);
    }
    console.log(`✓ Found pubkey via DNS-TXT: ${pubkey}`);
    const manifestUrl = opts.url ?? `https://${domain}/.well-known/webmcp.json`;
    const res = await fetch(manifestUrl);
    if (!res.ok) {
      console.error(`✗ Failed to fetch ${manifestUrl}: ${res.status}`);
      process.exit(1);
    }
    const m = (await res.json()) as Record<string, unknown> & { signature?: string };
    if (!m.signature) {
      console.error(`✗ Manifest at ${manifestUrl} has no \`signature\` field`);
      process.exit(1);
    }
    const ok = verifyManifest(m, m.signature, pubkey);
    if (!ok) {
      console.error(`✗ Signature verification FAILED`);
      process.exit(1);
    }
    console.log(`✓ Signature verified for ${domain}`);
  });

program
  .command('emit-graph <runId>')
  .description('Emit a 7-file v0.3 agent-guidance bundle from a synthesized SiteGraph')
  .option('-o, --output <dir>', 'Output directory', './webmcp-bundle')
  .option('-n, --name <name>', 'MCP server name (default: derived from URL)')
  .action(async (runId: string, opts: { output: string; name?: string }) => {
    const sg = await callApi<{
      url: string;
      tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown>; semantics: string }>;
      workflows: unknown[];
      decisions: unknown[];
      briefing: string;
    }>('/api/v1/synthesize', { method: 'POST', body: JSON.stringify({ runId }) });
    const { emitBundle } = await import('@phamnim/web3-webmcp');
    const name = opts.name ?? `webmcp-${new URL(sg.url).hostname.replace(/\W+/g, '-')}`;
    const manifest = {
      name,
      version: '0.3.0',
      description: `Agent-ready WebMCP for ${sg.url} (v0.3 — ${sg.tools.length} tools, ${sg.workflows.length} workflows)`,
      tools: sg.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema as { type: 'object' },
        ...(t.outputSchema ? { outputSchema: t.outputSchema as { type: 'object' } } : {}),
        serverCompatible: true,
      })),
    };
    const bundle = emitBundle({
      manifest: manifest as never,
      mode: 'self-host',
      domain: new URL(sg.url).hostname,
      siteGraph: sg as never,
    });
    const outDir = opts.output;
    mkdirSync(`${outDir}/public/.well-known`, { recursive: true });
    mkdirSync(`${outDir}/src`, { recursive: true });
    mkdirSync(`${outDir}/docs`, { recursive: true });
    writeFileSync(`${outDir}/public/.well-known/webmcp.json`, bundle.wellKnown);
    writeFileSync(`${outDir}/public/webmcp-tools.js`, bundle.browserBundle);
    writeFileSync(`${outDir}/src/webmcp-server.ts`, bundle.server);
    writeFileSync(`${outDir}/README.md`, bundle.readme);
    writeFileSync(`${outDir}/public/workflows.json`, bundle.workflows!);
    writeFileSync(`${outDir}/public/sitemap.json`, bundle.sitemap!);
    writeFileSync(`${outDir}/docs/decision-tree.md`, bundle.decisionTree!);
    writeFileSync(`${outDir}/docs/agent-briefing.md`, bundle.agentBriefing!);
    console.log(`✓ Wrote 7 artifacts to ${outDir}/`);
    console.log(`  manifest:        public/.well-known/webmcp.json`);
    console.log(`  browser bundle:  public/webmcp-tools.js`);
    console.log(`  server:          src/webmcp-server.ts`);
    console.log(`  workflows:       public/workflows.json`);
    console.log(`  sitemap:         public/sitemap.json`);
    console.log(`  decision tree:   docs/decision-tree.md`);
    console.log(`  agent briefing:  docs/agent-briefing.md`);
    console.log(`\nNext: npx web3-webmcp sign ${new URL(sg.url).hostname}`);
  });

program.parseAsync(process.argv).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
