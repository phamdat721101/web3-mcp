/**
 * crawler.test.ts — 8 unit tests for v0.3 PRD-A1.
 *
 * No network: fetcher + scan() are dependency-injected mocks. Verifies the
 * 10 acceptance criteria from PRD-A1 §7.
 */

import { describe, it, expect } from 'vitest';
import {
  crawl,
  parseRobots,
  robotsAllow,
  parseSitemap,
  extractLinks,
  extractTitle,
  estimatePageTokens,
  makeRunId,
  isAuthWalled,
  type CrawlOpts,
} from './crawler.js';

type MockResponse = { status: number; headers?: Record<string, string>; body?: string };
type FetchPlan = Record<string, MockResponse | ((url: string, opts?: { method?: string }) => MockResponse)>;

function mockFetcher(plan: FetchPlan): NonNullable<CrawlOpts['fetcher']> {
  return async (url, opts) => {
    const entry = plan[url];
    if (!entry) return { status: 404, headers: {}, body: '' };
    const r = typeof entry === 'function' ? entry(url, opts) : entry;
    return { status: r.status, headers: r.headers ?? {}, body: r.body ?? '' };
  };
}

function mockScan(htmlByUrl: Record<string, string>): NonNullable<CrawlOpts['scan']> {
  return async (url) => ({
    url,
    scannedAt: new Date().toISOString(),
    primitives: [],
    walletAdapter: 'unknown',
    chains: [],
    durationMs: 5,
    genericTools: [],
    _html: htmlByUrl[url] ?? '',
  } as never);
}

describe('robots.txt parser', () => {
  it('parses Disallow rules for matching User-agent and respects them', () => {
    const txt = `User-agent: *\nDisallow: /admin/\nDisallow: /private/\nUser-agent: BadBot\nDisallow: /`;
    const rules = parseRobots(txt, 'web3-webmcp-crawler/0.3');
    expect(rules.disallow.sort()).toEqual(['/admin/', '/private/']);
    expect(robotsAllow(rules, 'https://x.com/products')).toBe(true);
    expect(robotsAllow(rules, 'https://x.com/admin/users')).toBe(false);
  });
});

describe('sitemap.xml parser', () => {
  it('extracts <loc> URLs', () => {
    const xml = `<urlset><url><loc>https://x.com/a</loc></url><url><loc>https://x.com/b</loc></url></urlset>`;
    expect(parseSitemap(xml)).toEqual(['https://x.com/a', 'https://x.com/b']);
  });
});

describe('crawler bounds — depth/breadth/token', () => {
  it('respects maxPages even when sitemap is large', async () => {
    const seeds = Array.from({ length: 50 }, (_, i) => `https://x.com/p${i}`);
    const sitemap = `<urlset>${seeds.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;
    const fetcher = mockFetcher({
      'https://x.com/robots.txt': { status: 200, body: '' },
      'https://x.com/sitemap.xml': { status: 200, body: sitemap },
      ...Object.fromEntries(seeds.map((u) => [u, { status: 200, body: '<html><title>P</title></html>' }])),
    });
    const result = await crawl('https://x.com/', { fetcher, scan: mockScan({}), maxPages: 5, maxDepth: 0, concurrency: 2 });
    expect(result.pages.length).toBe(5);
    expect(result.stats.pagesScanned).toBe(5);
  });

  it('enforces maxDepth on link-graph BFS fallback (no sitemap)', async () => {
    const fetcher = mockFetcher({
      'https://x.com/robots.txt': { status: 404 },
      'https://x.com/sitemap.xml': { status: 404 },
      'https://x.com/': { status: 200, body: `<html><a href="/d1">d1</a></html>` },
      'https://x.com/d1': { status: 200, body: `<html><a href="/d2">d2</a></html>` },
      'https://x.com/d2': { status: 200, body: `<html><a href="/d3">d3</a></html>` },
      'https://x.com/d3': { status: 200, body: `<html></html>` },
    });
    const result = await crawl('https://x.com/', { fetcher, scan: mockScan({}), maxDepth: 1, maxPages: 20 });
    const urls = result.pages.map((p) => p.url).sort();
    // depth 0: /, depth 1: /d1. /d2, /d3 must be skipped (depth >= maxDepth).
    expect(urls).toEqual(['https://x.com/', 'https://x.com/d1']);
  });

  it('enforces maxTokens budget across pages', async () => {
    // Each page generates ~12500 chars JSON, so ~3125 tokens. Budget 8000 → 2 pages max.
    const big = 'x'.repeat(12500);
    const fetcher = mockFetcher({
      'https://x.com/robots.txt': { status: 404 },
      'https://x.com/sitemap.xml': { status: 404 },
      'https://x.com/': { status: 200, body: `<html><a href="/a">a</a><a href="/b">b</a><a href="/c">c</a></html>` },
      'https://x.com/a': { status: 200, body: '<html></html>' },
      'https://x.com/b': { status: 200, body: '<html></html>' },
      'https://x.com/c': { status: 200, body: '<html></html>' },
    });
    const fatScan = async (url: string) =>
      ({
        url,
        scannedAt: new Date().toISOString(),
        primitives: [{ name: 'fat', detected: false, confidence: 0, evidence: [big] }],
        walletAdapter: 'unknown',
        chains: [],
        durationMs: 5,
        genericTools: [],
      } as never);
    const result = await crawl('https://x.com/', { fetcher, scan: fatScan, maxTokens: 8000, maxPages: 20, concurrency: 1 });
    expect(result.pages.length).toBeLessThanOrEqual(3);
    expect(result.stats.totalLlmTokensUsed).toBeGreaterThan(0);
  });
});

describe('crawler — robots.txt + auth-wall handling', () => {
  it('skips robots.txt-disallowed pages and records the error', async () => {
    const fetcher = mockFetcher({
      'https://x.com/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /admin/' },
      'https://x.com/sitemap.xml': { status: 404 },
      'https://x.com/': { status: 200, body: `<html><a href="/admin/">a</a><a href="/ok">ok</a></html>` },
      'https://x.com/ok': { status: 200, body: '<html></html>' },
    });
    const result = await crawl('https://x.com/', { fetcher, scan: mockScan({}), maxDepth: 1 });
    expect(result.stats.pagesRobotsBlocked).toBe(1);
    expect(result.errors.some((e) => e.includes('robots.txt') && e.includes('/admin/'))).toBe(true);
    expect(result.pages.map((p) => p.url)).toContain('https://x.com/ok');
    expect(result.pages.map((p) => p.url)).not.toContain('https://x.com/admin/');
  });

  it('detects auth-walled pages via 302 → /login redirect', async () => {
    const fetcher = mockFetcher({
      'https://x.com/robots.txt': { status: 404 },
      'https://x.com/sitemap.xml': { status: 404 },
      'https://x.com/': { status: 200, body: `<html><a href="/protected">p</a></html>` },
      'https://x.com/protected': (_u, opts) =>
        opts?.method === 'HEAD'
          ? { status: 302, headers: { location: '/login?return=/protected' } }
          : { status: 200, body: '<html></html>' },
    });
    const result = await crawl('https://x.com/', { fetcher, scan: mockScan({}), maxDepth: 1 });
    expect(result.stats.pagesAuthWalled).toBe(1);
    expect(result.errors.some((e) => e.includes('auth-walled'))).toBe(true);
    // Confirm isAuthWalled standalone too:
    expect(await isAuthWalled('https://x.com/protected', fetcher, 'ua/1')).toBe(true);
  });
});

describe('crawler — idempotency + helpers', () => {
  it('makeRunId is deterministic per (url, ts) tuple and unique across timestamps', () => {
    const a = makeRunId('https://x.com', 1000);
    const b = makeRunId('https://x.com', 1000);
    const c = makeRunId('https://x.com', 1001);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[a-f0-9]{32}$/);
  });

  it('extractLinks dedupes + filters off-host + estimatePageTokens > 0', () => {
    const html = `
      <a href="/a">A</a>
      <a href="/a">A again</a>
      <a href="/b#frag">B</a>
      <a href="https://other.com/x">other</a>
      <a href="mailto:nope">mail</a>`;
    const links = extractLinks(html, 'https://x.com/');
    expect(links.sort()).toEqual(['https://x.com/a', 'https://x.com/b']);
    expect(extractTitle('<title> Hello \n World </title>')).toBe('Hello World');
    expect(
      estimatePageTokens({
        url: 'x',
        scannedAt: 't',
        primitives: [],
        walletAdapter: 'unknown',
        chains: [],
        durationMs: 0,
      } as never),
    ).toBeGreaterThan(0);
  });

  it('records error stats and returns valid CrawlResult shape', async () => {
    const fetcher = mockFetcher({
      'https://x.com/robots.txt': { status: 404 },
      'https://x.com/sitemap.xml': { status: 404 },
      'https://x.com/': { status: 200, body: '<html></html>' },
    });
    const result = await crawl('https://x.com/', { fetcher, scan: mockScan({}) });
    expect(result.url).toBe('https://x.com/');
    expect(result.runId).toMatch(/^[a-f0-9]{32}$/);
    expect(result.pages).toHaveLength(1);
    expect(result.stats).toEqual(
      expect.objectContaining({
        pagesScanned: 1,
        pagesAuthWalled: 0,
        pagesRobotsBlocked: 0,
        totalLlmTokensUsed: expect.any(Number),
        durationMs: expect.any(Number),
      }),
    );
    expect(typeof result.crawledAt).toBe('string');
  });
});
