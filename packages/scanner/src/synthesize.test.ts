/**
 * synthesize.test.ts — 6 unit tests for v0.3 PRD-A2.
 *
 * No network, no real LLM. Mock LlmProvider returns deterministic JSON.
 */

import { describe, it, expect, vi } from 'vitest';
import { synthesize, dedupTools, fallbackSiteGraph, isSiteGraph } from './synthesize.js';
import type { CrawlResult, PageScan } from './crawler.js';
import type { LlmProvider } from '@webmcp/shared';

const mkPage = (url: string, tools: PageScan['genericTools'], depth = 0): PageScan => ({
  url,
  scannedAt: 't',
  primitives: [],
  walletAdapter: 'unknown',
  chains: [],
  durationMs: 1,
  genericTools: tools,
  depth,
  linksFound: [],
  title: url,
});

const mkCrawl = (pages: PageScan[]): CrawlResult => ({
  url: 'https://x.com',
  runId: 'r1'.padEnd(32, '0'),
  pages,
  errors: [],
  stats: { pagesScanned: pages.length, pagesAuthWalled: 0, pagesRobotsBlocked: 0, totalLlmTokensUsed: 0, durationMs: 100 },
  crawledAt: '2026-06-22T00:00:00Z',
});

const mkTool = (name: string, urlTemplate: string, confidence = 0.8): PageScan['genericTools'][number] => ({
  name,
  description: `desc of ${name}`,
  inputSchema: { type: 'object', properties: {} },
  semantics: 'read',
  call: { method: 'GET', urlTemplate },
  proposedPrice: { priceMicroUsdc: 0 },
  confidence,
});

const mockLlm = (response: string): LlmProvider => ({
  id: 'anthropic',
  complete: vi.fn().mockResolvedValue(response),
});

describe('dedupTools — cross-page tool unification', () => {
  it('merges same name + same urlTemplate into one entry; tracks appearsOnPages', () => {
    const tA = mkTool('search', '/api/search', 0.7);
    const tB = mkTool('search', '/api/search', 0.9);
    const tC = mkTool('checkout', '/api/checkout', 0.5);
    const pages = [
      mkPage('https://x.com/a', [tA, tC]),
      mkPage('https://x.com/b', [tB]),
      mkPage('https://x.com/c', [tA]),
    ];
    const out = dedupTools(pages);
    const search = out.find((t) => t.name === 'search')!;
    expect(search.appearsOnPages.sort()).toEqual(['https://x.com/a', 'https://x.com/b', 'https://x.com/c']);
    expect(search.confidence).toBe(0.9); // max of 0.7/0.9
    expect(out.find((t) => t.name === 'checkout')!.appearsOnPages).toEqual(['https://x.com/a']);
    expect(out[0]!.name).toBe('search'); // sorted by confidence desc
  });
});

describe('synthesize — happy path with mock LLM', () => {
  it('parses valid JSON output into SiteGraph with workflows + decisions + briefing', async () => {
    const tool = mkTool('search', '/q');
    const crawl = mkCrawl([mkPage('https://x.com/', [tool])]);
    const llm = mockLlm(
      JSON.stringify({
        workflows: [
          {
            name: 'find-and-buy',
            description: 'desc',
            triggerIntent: 'user wants to buy',
            steps: [{ page: 'https://x.com/', tool: 'search', rationale: 'to find product' }],
          },
        ],
        decisions: [{ if: 'user asks for product', then: ['find-and-buy'], rationale: 'covers most' }],
        briefing: `## Site Purpose\nA search site.\n## Key Workflows\nfind-and-buy\n## Tool Catalog\nsearch\n## Decision Tree\n...\n## Limitations\nNone\n## Trust\nUnsigned`,
      }),
    );
    const sg = await synthesize(crawl, { llmProvider: llm });
    expect(isSiteGraph(sg)).toBe(true);
    expect(sg.tools).toHaveLength(1);
    expect(sg.workflows).toHaveLength(1);
    expect(sg.workflows[0]!.steps).toHaveLength(1);
    expect(sg.decisions).toHaveLength(1);
    expect(sg.stats.workflowsCount).toBe(1);
    expect(sg.briefing).toContain('## Site Purpose');
  });
});

describe('synthesize — fallback when LLM unavailable', () => {
  it('returns valid SiteGraph with empty workflows + structured briefing when llmProvider=null', async () => {
    const crawl = mkCrawl([mkPage('https://x.com/', [mkTool('t', '/t')])]);
    const sg = await synthesize(crawl, { llmProvider: null });
    expect(isSiteGraph(sg)).toBe(true);
    expect(sg.workflows).toEqual([]);
    expect(sg.decisions).toEqual([]);
    expect(sg.tools).toHaveLength(1);
    expect(sg.briefing).toContain('## Site Purpose');
    expect(sg.briefing).toContain('## Limitations');
    expect(sg.stats.workflowsCount).toBe(0);
  });
});

describe('synthesize — determinism for same input', () => {
  it('same crawl + same mock LLM response → same SiteGraph (excluding non-deterministic parts)', async () => {
    const crawl = mkCrawl([mkPage('https://x.com/', [mkTool('t', '/t')])]);
    const llmJson = JSON.stringify({
      workflows: [{ name: 'w', description: 'd', triggerIntent: 'i', steps: [{ page: 'https://x.com/', tool: 't', rationale: 'r' }] }],
      decisions: [{ if: 'a', then: ['t'], rationale: 'b' }],
      briefing: '## Site Purpose\nx\n## Key Workflows\n## Tool Catalog\n## Decision Tree\n## Limitations\n## Trust\n',
    });
    const a = await synthesize(crawl, { llmProvider: mockLlm(llmJson) });
    const b = await synthesize(crawl, { llmProvider: mockLlm(llmJson) });
    expect(a.workflows).toEqual(b.workflows);
    expect(a.decisions).toEqual(b.decisions);
    expect(a.tools).toEqual(b.tools);
    expect(a.briefing).toEqual(b.briefing);
  });
});

describe('synthesize — briefing token cap enforcement', () => {
  it('truncates briefings exceeding maxBriefingChars and appends marker', async () => {
    const crawl = mkCrawl([mkPage('https://x.com/', [mkTool('t', '/t')])]);
    const longBriefing = '## Site Purpose\n' + 'x'.repeat(20_000);
    const llm = mockLlm(JSON.stringify({ workflows: [], decisions: [], briefing: longBriefing }));
    const sg = await synthesize(crawl, { llmProvider: llm, maxBriefingChars: 1000 });
    expect(sg.briefing.length).toBeLessThanOrEqual(1100); // cap + marker
    expect(sg.briefing).toContain('truncated to fit briefing budget');
  });
});

describe('synthesize — invalid LLM JSON triggers retry then fallback', () => {
  it('retries once on parse failure; falls back when both retries fail', async () => {
    const crawl = mkCrawl([mkPage('https://x.com/', [mkTool('t', '/t')])]);
    let calls = 0;
    const llm: LlmProvider = {
      id: 'anthropic',
      complete: async () => {
        calls++;
        return 'not even close to JSON';
      },
    };
    const sg = await synthesize(crawl, { llmProvider: llm });
    expect(calls).toBe(2); // initial + 1 retry
    expect(sg.workflows).toEqual([]);
    expect(sg.briefing).toContain('LLM returned invalid JSON after retry');
  });
});

describe('fallbackSiteGraph standalone', () => {
  it('builds a valid SiteGraph from CrawlResult without an LLM', () => {
    const crawl = mkCrawl([mkPage('https://x.com/', [mkTool('t', '/t')])]);
    const sg = fallbackSiteGraph(crawl, 'test reason');
    expect(isSiteGraph(sg)).toBe(true);
    expect(sg.briefing).toContain('test reason');
  });
});


// --- v0.2.5 Task 9 — dedup promotes existing-webmcp on conflict ----------

describe('dedupTools — v0.2.5 existing-webmcp promotion', () => {
  it('promotes metadata to existing-webmcp when one of the merged tools came from imperative source', () => {
    const fromForm = mkTool('search', '/api/search', 0.85);
    fromForm.source = 'form';
    fromForm.sourceEvidence = 'GET /api/search';
    fromForm.description = 'form-derived';

    const fromExistingWebMCP = mkTool('search', '/api/search', 1.0);
    fromExistingWebMCP.source = 'existing-webmcp';
    fromExistingWebMCP.sourceEvidence = 'navigator.modelContext.registerTool';
    fromExistingWebMCP.description = 'existing-webmcp-derived';

    const out = dedupTools([
      mkPage('https://x.com/a', [fromForm]),
      mkPage('https://x.com/b', [fromExistingWebMCP]),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.source).toBe('existing-webmcp');
    expect(out[0]!.description).toBe('existing-webmcp-derived');
    expect(out[0]!.confidence).toBe(1.0);
    expect(out[0]!.appearsOnPages.sort()).toEqual(['https://x.com/a', 'https://x.com/b']);
  });
});
