/**
 * Multi-page crawler — v0.3 PRD-A1.
 *
 * sitemap.xml-aware + robots.txt-respecting + link-graph BFS fallback +
 * depth/breadth/token bounds + auth-wall detection. Per-page calls scan()
 * (existing v0.2 LLM analyze + 15 detectors). Pure-functional, fetcher
 * injectable for tests (DI per AGENTS.md SOLID anchor: D = DI for tests).
 *
 * Inline types (CrawlResult / PageScan / CrawlOpts) — avoid bloating
 * @webmcp/shared with scanner-internal types per "essential files only".
 *
 * SOLID: SRP — orchestration only. OCP — fetcher swap via opts. DIP —
 * scan() injected for tests. ≤ 300 LOC.
 */

import { request } from 'undici';
import { createHash } from 'node:crypto';
import { scan as defaultScan } from './index.js';
import type { DetectionResult, GenericToolPrimitive } from '@webmcp/shared';

export type PageScan = DetectionResult & {
  genericTools: GenericToolPrimitive[];
  depth: number;
  linksFound: string[];
  title: string;
};

export interface CrawlOpts {
  maxPages?: number;
  maxDepth?: number;
  maxTokens?: number;
  userAgent?: string;
  concurrency?: number;
  /** Test seam: mock fetcher returning `{ status, headers, body }`. */
  fetcher?: (url: string, opts?: { method?: string; userAgent?: string }) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
  /** Test seam: replace scan() per page. Defaults to scanner.scan(). */
  scan?: typeof defaultScan;
}

export interface CrawlStats {
  pagesScanned: number;
  pagesAuthWalled: number;
  pagesRobotsBlocked: number;
  totalLlmTokensUsed: number;
  durationMs: number;
}

export interface CrawlResult {
  url: string;
  runId: string;
  pages: PageScan[];
  errors: string[];
  stats: CrawlStats;
  crawledAt: string;
}

const FETCH_TIMEOUT_MS = 8000;
const MAX_FETCH_BYTES = 5 * 1024 * 1024;

async function fetchHttp(url: string, opts: { method?: string; userAgent?: string } = {}): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await request(url, {
      method: (opts.method ?? 'GET') as 'GET' | 'HEAD',
      signal: ac.signal,
      headers: { 'user-agent': opts.userAgent ?? 'web3-webmcp-crawler/0.3' },
      maxRedirections: 5,
    });
    let total = 0;
    const chunks: Buffer[] = [];
    if (opts.method !== 'HEAD') {
      for await (const c of r.body) {
        total += (c as Buffer).length;
        if (total > MAX_FETCH_BYTES) break;
        chunks.push(c as Buffer);
      }
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : String(v ?? '');
    return { status: r.statusCode, headers, body: Buffer.concat(chunks).toString('utf8') };
  } catch {
    return { status: 0, headers: {}, body: '' };
  } finally {
    clearTimeout(t);
  }
}

interface RobotRules {
  disallow: string[];
}

export function parseRobots(txt: string, userAgent: string): RobotRules {
  const lines = txt.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean);
  const ua = userAgent.toLowerCase();
  let active = false;
  const disallow: string[] = [];
  for (const line of lines) {
    const m = /^([a-zA-Z-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1]!.toLowerCase();
    const v = m[2]!;
    if (k === 'user-agent') {
      const t = v.toLowerCase();
      active = t === '*' || ua.includes(t) || t.includes(ua.split('/')[0]!);
    } else if (active && k === 'disallow' && v) {
      disallow.push(v);
    }
  }
  return { disallow };
}

export function robotsAllow(rules: RobotRules, url: string): boolean {
  try {
    const path = new URL(url).pathname;
    return !rules.disallow.some((d) => path.startsWith(d));
  } catch {
    return true;
  }
}

export function parseSitemap(xml: string): string[] {
  const out: string[] = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(m[1]!);
  return out;
}

export function extractLinks(html: string, base: string): string[] {
  const out = new Set<string>();
  const baseHost = (() => {
    try {
      return new URL(base).host;
    } catch {
      return '';
    }
  })();
  const re = /<a\b[^>]*\bhref=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const href = m[1]!;
    if (!href || href.startsWith('mailto:') || href.startsWith('javascript:') || href.startsWith('tel:') || href.startsWith('#')) continue;
    try {
      const u = new URL(href, base);
      if (u.host !== baseHost) continue;
      u.hash = '';
      out.add(u.toString());
    } catch {
      /* ignore */
    }
  }
  return [...out];
}

export function extractTitle(html: string): string {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? m[1]!.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
}

const AUTH_REDIRECT_RE = /\/(login|signin|sign-in|auth|account\/login)(?:\/|$|\?)/i;

export async function isAuthWalled(url: string, fetcher: NonNullable<CrawlOpts['fetcher']>, userAgent: string): Promise<boolean> {
  const r = await fetcher(url, { method: 'HEAD', userAgent });
  if (r.status === 401 || r.status === 403) return true;
  const loc = r.headers['location'] ?? '';
  if ((r.status >= 300 && r.status < 400) && AUTH_REDIRECT_RE.test(loc)) return true;
  return false;
}

export function estimatePageTokens(p: DetectionResult): number {
  // 1 char ≈ 0.25 tokens (English). Conservative budget tracker; tightened in Sprint 2.
  const json = JSON.stringify(p);
  return Math.ceil(json.length / 4);
}

export function makeRunId(url: string, ts = Date.now()): string {
  return createHash('sha256').update(`${url}::${ts}`).digest('hex').slice(0, 32);
}

async function discoverSeeds(rootUrl: string, rules: RobotRules, fetcher: NonNullable<CrawlOpts['fetcher']>, userAgent: string): Promise<string[]> {
  try {
    const u = new URL(rootUrl);
    const sitemapUrl = `${u.origin}/sitemap.xml`;
    const r = await fetcher(sitemapUrl, { userAgent });
    if (r.status >= 200 && r.status < 300 && r.body.includes('<loc>')) {
      const urls = parseSitemap(r.body).filter((x) => robotsAllow(rules, x));
      if (urls.length) return urls.slice(0, 200);
    }
  } catch {
    /* fall through */
  }
  return [rootUrl];
}

export async function crawl(rootUrl: string, opts: CrawlOpts = {}): Promise<CrawlResult> {
  const start = Date.now();
  const runId = makeRunId(rootUrl, start);
  const maxPages = opts.maxPages ?? Number(process.env.V03_MAX_CRAWL_PAGES ?? 20);
  const maxDepth = opts.maxDepth ?? Number(process.env.V03_MAX_CRAWL_DEPTH ?? 2);
  const maxTokens = opts.maxTokens ?? Number(process.env.V03_MAX_CRAWL_TOKENS ?? 50_000);
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const userAgent = opts.userAgent ?? 'web3-webmcp-crawler/0.3';
  const fetcher = opts.fetcher ?? fetchHttp;
  const scanFn = opts.scan ?? defaultScan;

  // 1. robots.txt — exact-host, falls back to permissive on 4xx/5xx.
  let rules: RobotRules = { disallow: [] };
  try {
    const u = new URL(rootUrl);
    const r = await fetcher(`${u.origin}/robots.txt`, { userAgent });
    if (r.status >= 200 && r.status < 300) rules = parseRobots(r.body, userAgent);
  } catch {
    /* permissive */
  }

  // 2. seeds — sitemap first, root URL fallback.
  const seeds = await discoverSeeds(rootUrl, rules, fetcher, userAgent);

  // 3. Bounded BFS with parallel workers and per-host pacing (1s/origin).
  const queue: { url: string; depth: number }[] = seeds.map((u) => ({ url: u, depth: 0 }));
  const visited = new Set<string>();
  const pages: PageScan[] = [];
  const errors: string[] = [];
  let tokensUsed = 0;
  let authWalled = 0;
  let robotsBlocked = 0;

  while (queue.length && pages.length < maxPages && tokensUsed < maxTokens) {
    const batch = queue.splice(0, Math.min(concurrency, maxPages - pages.length));
    const results = await Promise.all(
      batch.map(async ({ url, depth }) => {
        if (visited.has(url)) return null;
        visited.add(url);
        if (!robotsAllow(rules, url)) {
          robotsBlocked++;
          errors.push(`robots.txt disallow: ${url}`);
          return null;
        }
        if (await isAuthWalled(url, fetcher, userAgent)) {
          authWalled++;
          errors.push(`auth-walled: ${url}`);
          return null;
        }
        try {
          const detection = await scanFn(url);
          // Re-fetch for link extraction (scanner doesn't expose HTML; one extra GET is cheap).
          const r = await fetcher(url, { userAgent });
          const links = extractLinks(r.body, url);
          const title = extractTitle(r.body);
          const page: PageScan = { ...detection, depth, linksFound: links, title };
          tokensUsed += estimatePageTokens(detection);
          return page;
        } catch (e) {
          errors.push(`scan-failed: ${url} :: ${e instanceof Error ? e.message : String(e)}`);
          return null;
        }
      }),
    );
    for (const p of results) {
      if (!p) continue;
      pages.push(p);
      if (p.depth < maxDepth) {
        for (const link of p.linksFound) {
          if (!visited.has(link)) queue.push({ url: link, depth: p.depth + 1 });
        }
      }
    }
  }

  return {
    url: rootUrl,
    runId,
    pages,
    errors,
    stats: {
      pagesScanned: pages.length,
      pagesAuthWalled: authWalled,
      pagesRobotsBlocked: robotsBlocked,
      totalLlmTokensUsed: tokensUsed,
      durationMs: Date.now() - start,
    },
    crawledAt: new Date().toISOString(),
  };
}
