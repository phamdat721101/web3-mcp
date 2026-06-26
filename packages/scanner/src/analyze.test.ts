/**
 * analyze.test.ts — v0.2.5 PRD-L3.
 *
 * Task 5 (this commit): 1 corpus-diversification test + 1 budget-cap test.
 * Task 6 will add 4 provenance-validator tests.
 * Task 7 will add 2 fallback tests.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  analyze,
  compressCorpus,
  isValidPrimitive,
  MAX_INPUT_CHARS,
  synthesizeWithoutLlm,
  type AnalyzeInput,
} from './analyze.js';
import { emptyDomFeatures, type DomFeatures } from './dom-parser.js';
import type { WebMCPCall } from './webmcp-detector.js';
import type { LlmProvider } from '@webmcp/shared';

function mkInput(over: Partial<AnalyzeInput> = {}): AnalyzeInput {
  return {
    url: 'https://x.com',
    html: '',
    scriptBundleSamples: [],
    domFeatures: emptyDomFeatures(),
    webMCPCalls: [],
    ...over,
  };
}

describe('analyze.compressCorpus — per-site diversification (Task 5)', () => {
  it('produces dramatically different output for HN-shape vs Wikipedia-shape', () => {
    const hnInput = mkInput({
      url: 'https://news.ycombinator.com',
      domFeatures: {
        ...emptyDomFeatures(),
        title: 'Hacker News',
        forms: [{ action: 'https://news.ycombinator.com/search', method: 'GET', fields: [{ name: 'q', type: 'text', required: true }] }],
        tables: [{ columns: ['rank', 'title', 'score'], rowCount: 30 }],
        links: [{ href: 'https://news.ycombinator.com/news', text: 'new', isInternal: true }],
      },
    });
    const wikiInput = mkInput({
      url: 'https://wiki.org',
      domFeatures: {
        ...emptyDomFeatures(),
        title: 'Article',
        semanticElements: { nav: 0, header: 1, main: 1, article: 1, section: 3, aside: 0, footer: 1 },
        jsonLd: [{ '@type': 'Article', headline: 'a' }],
      },
    });

    const a = compressCorpus(hnInput);
    const b = compressCorpus(wikiInput);

    // Both non-empty
    expect(a.length).toBeGreaterThan(50);
    expect(b.length).toBeGreaterThan(50);
    // Significantly different
    expect(a).not.toEqual(b);
    expect(a).toContain('## Forms');
    expect(a).toContain('## Tables');
    expect(b).toContain('## Structure');
    expect(b).toContain('## Structured Data');
  });

  it('emits "## Existing WebMCP" section as the highest-priority signal', () => {
    const out = compressCorpus(
      mkInput({
        webMCPCalls: [{ name: 'do-x', source: 'imperative', hasInputSchema: true, evidence: '...' }],
      }),
    );
    expect(out).toContain('## Existing WebMCP');
    expect(out).toContain('imperative::do-x');
    // Section comes before Forms
    const wmIdx = out.indexOf('## Existing WebMCP');
    const formsIdx = out.indexOf('## Forms');
    if (formsIdx >= 0) expect(wmIdx).toBeLessThan(formsIdx);
  });

  it('always honors the ≤16K char budget regardless of input richness', () => {
    const huge = mkInput({
      url: 'https://x.com',
      domFeatures: {
        ...emptyDomFeatures(),
        title: 'X',
        forms: Array.from({ length: 50 }, (_, i) => ({
          action: `/api/${i}`,
          method: 'POST' as const,
          fields: [{ name: 'a', type: 'text', required: false }],
        })),
        links: Array.from({ length: 200 }, (_, i) => ({ href: `https://x.com/${i}`, text: `link-${i}`, isInternal: true })),
      },
      scriptBundleSamples: ['x'.repeat(20_000)],
    });
    const out = compressCorpus(huge);
    expect(out.length).toBeLessThanOrEqual(MAX_INPUT_CHARS);
  });
});


// --- Task 6: provenance validator -------------------------------------

const validBase = {
  description: 'd',
  inputSchema: { type: 'object' as const, properties: {} },
  semantics: 'read' as const,
  confidence: 0.9,
};

describe('analyze.isValidPrimitive — provenance (Task 6)', () => {
  const dom: DomFeatures = {
    ...emptyDomFeatures(),
    forms: [{ action: 'https://x.com/api/orders', method: 'POST', fields: [] }],
    buttons: [{ text: 'Buy now', dataAction: 'add-to-cart' }],
    tables: [{ columns: ['rank', 'title', 'score'], rowCount: 30 }],
    links: [{ href: 'https://x.com/products', text: 'Products', isInternal: true }],
    jsonLd: [{ '@type': 'Product', name: 'item' }],
  };
  const webmcp: WebMCPCall[] = [{ name: 'do-x', source: 'imperative', hasInputSchema: true, evidence: '...' }];

  it('PASS — source=form with sourceEvidence containing the form action', () => {
    const t = { ...validBase, name: 'create-order', source: 'form', sourceEvidence: 'POST https://x.com/api/orders' };
    expect(isValidPrimitive(t, dom, webmcp)).toBe(true);
  });

  it('DROP — source=form with sourceEvidence not matching any form', () => {
    const t = { ...validBase, name: 'fake-order', source: 'form', sourceEvidence: 'POST /no-such-action' };
    expect(isValidPrimitive(t, dom, webmcp)).toBe(false);
  });

  it('PASS — source=existing-webmcp with name exactly matching a WebMCPCall', () => {
    const t = { ...validBase, name: 'do-x', source: 'existing-webmcp', sourceEvidence: 'imperative' };
    expect(isValidPrimitive(t, dom, webmcp)).toBe(true);
  });

  it('DROP — source=existing-webmcp with name not in webmcp[]', () => {
    const t = { ...validBase, name: 'do-y', source: 'existing-webmcp', sourceEvidence: 'imperative' };
    expect(isValidPrimitive(t, dom, webmcp)).toBe(false);
  });

  it('DROP — source field missing entirely', () => {
    const t = { ...validBase, name: 'orphan' };
    expect(isValidPrimitive(t, dom, webmcp)).toBe(false);
  });

  it('PASS — source=button with evidence containing button text', () => {
    const t = { ...validBase, name: 'add-to-cart', source: 'button', sourceEvidence: '[Buy now]', semantics: 'write' as const };
    expect(isValidPrimitive(t, dom, webmcp)).toBe(true);
  });

  it('PASS — source=table with evidence containing a column name', () => {
    const t = { ...validBase, name: 'list-stories', source: 'table', sourceEvidence: 'table[rank,title]' };
    expect(isValidPrimitive(t, dom, webmcp)).toBe(true);
  });

  it('PASS — source=bundle-pattern only when confidence ≤ 0.5', () => {
    const ok = { ...validBase, name: 'pat', source: 'bundle-pattern', sourceEvidence: 'matched X', confidence: 0.4 };
    const bad = { ...validBase, name: 'pat2', source: 'bundle-pattern', sourceEvidence: 'matched Y', confidence: 0.9 };
    expect(isValidPrimitive(ok, dom, webmcp)).toBe(true);
    expect(isValidPrimitive(bad, dom, webmcp)).toBe(false);
  });
});

describe('analyze() — hallucination drop end-to-end (Task 6)', () => {
  const dom: DomFeatures = {
    ...emptyDomFeatures(),
    forms: [{ action: '/search', method: 'GET', fields: [{ name: 'q', type: 'text', required: true }] }],
  };
  const llmReturning = (raw: string): LlmProvider => ({
    id: 'anthropic',
    complete: vi.fn().mockResolvedValue(raw),
  });

  it('keeps validated tools, drops hallucinated ones', async () => {
    const llmJson = JSON.stringify([
      { ...validBase, name: 'search-site', source: 'form', sourceEvidence: 'GET /search' }, // PASS
      { ...validBase, name: 'fake', source: 'form', sourceEvidence: 'POST /not-a-real-action' }, // DROP
      { ...validBase, name: 'no-source' }, // DROP — missing source
    ]);
    const out = await analyze(
      { url: 'https://x.com', html: '', scriptBundleSamples: [], domFeatures: dom, webMCPCalls: [] },
      llmReturning(llmJson),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBe('search-site');
  });
});


// --- Task 7: deterministic fallback ----------------------------------

describe('analyze.synthesizeWithoutLlm — deterministic fallback (Task 7)', () => {
  it('emits ≥3 tools for HN-shape (form + table + button-with-data-action)', () => {
    const dom: DomFeatures = {
      ...emptyDomFeatures(),
      title: 'HN',
      forms: [{ action: 'https://news.ycombinator.com/search', method: 'GET', fields: [{ name: 'q', type: 'text', required: true }] }],
      tables: [{ columns: ['rank', 'title', 'score'], rowCount: 30 }],
      buttons: [{ text: 'Upvote', dataAction: 'upvote' }],
    };
    const out = synthesizeWithoutLlm(dom, []);
    expect(out.length).toBeGreaterThanOrEqual(3);
    expect(out.find((t) => t.name === 'search-search')).toBeDefined();
    expect(out.find((t) => t.name?.startsWith('list-'))).toBeDefined();
    expect(out.find((t) => t.name === 'upvote')).toBeDefined();
    // All produced tools carry source + sourceEvidence (uniform with LLM path).
    for (const t of out) {
      expect(t.source).toBeTruthy();
      expect(t.sourceEvidence).toBeTruthy();
    }
  });

  it('emits 0 tools for example.com-shape (no forms, no tables, no actionable buttons)', () => {
    const dom: DomFeatures = { ...emptyDomFeatures(), title: 'Example Domain' };
    const out = synthesizeWithoutLlm(dom, []);
    expect(out).toEqual([]);
  });

  it('preserves existing WebMCP calls byte-identical at confidence 1.0', () => {
    const out = synthesizeWithoutLlm(emptyDomFeatures(), [
      { name: 'foo', description: 'F', source: 'imperative', hasInputSchema: true, evidence: 'navigator…' },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: 'foo', description: 'F', source: 'existing-webmcp', confidence: 1.0 });
  });

  it('emits goto-* tools from internal navigation links (SPA floor)', () => {
    const dom: DomFeatures = {
      ...emptyDomFeatures(),
      title: 'YieldApp',
      links: [
        { href: 'https://yield.example/pools', text: 'Pools', isInternal: true },
        { href: 'https://yield.example/stake', text: 'Stake', isInternal: true },
        { href: 'https://twitter.com/x', text: 'Twitter', isInternal: false }, // external, skipped
      ],
    };
    const out = synthesizeWithoutLlm(dom, []);
    expect(out.length).toBe(2);
    expect(out.every((t) => t.source === 'navigation')).toBe(true);
    expect(out.find((t) => t.name.includes('pools'))).toBeDefined();
    expect(out.find((t) => t.name.includes('stake'))).toBeDefined();
  });

  it('emits get-* tools from JSON-LD structured data', () => {
    const dom: DomFeatures = {
      ...emptyDomFeatures(),
      title: 'Product page',
      jsonLd: [{ '@context': 'https://schema.org', '@type': 'Product', name: 'Widget' }],
    };
    const out = synthesizeWithoutLlm(dom, []);
    expect(out.length).toBe(1);
    expect(out[0]!.source).toBe('structured-data');
    expect(out[0]!.name).toBe('get-product');
  });

  it('emits action tools from buttons with only aria-label (no data-action)', () => {
    const dom: DomFeatures = {
      ...emptyDomFeatures(),
      title: 'App',
      buttons: [{ text: 'Connect Wallet', ariaLabel: 'Open wallet connection modal' }],
    };
    const out = synthesizeWithoutLlm(dom, []);
    expect(out.length).toBe(1);
    expect(out[0]!.source).toBe('button');
    expect(out[0]!.confidence).toBe(0.7); // lower than data-action path's 0.85
  });
});

describe('analyze() — LLM-unavailable path uses fallback (Task 7)', () => {
  it('falls back to deterministic synthesizer when provider is null', async () => {
    const dom: DomFeatures = {
      ...emptyDomFeatures(),
      forms: [{ action: '/search', method: 'GET', fields: [{ name: 'q', type: 'text', required: false }] }],
    };
    const out = await analyze(
      { url: 'https://x.com', html: '', scriptBundleSamples: [], domFeatures: dom, webMCPCalls: [] },
      null, // explicit null = no LLM
    );
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(out[0]!.source).toBe('form');
  });
});
