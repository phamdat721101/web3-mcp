/**
 * dom-parser.test.ts — v0.2.5 PRD-L1.
 *
 * Fixtures intentionally inline + minimal (real HTML shapes are too large for
 * a unit test; we synthesize the smallest HTML that triggers each path).
 *
 * SOLID — DIP: every test passes raw HTML strings; zero I/O.
 */

import { describe, expect, it } from 'vitest';
import { emptyDomFeatures, parseHtml } from './dom-parser.js';

describe('dom-parser — Task 1 contract', () => {
  it('returns full DomFeatures shape on empty input', () => {
    const f = parseHtml('<html></html>', 'https://example.com');
    expect(Object.keys(f).sort()).toEqual(Object.keys(emptyDomFeatures()).sort());
    expect(f.title).toBe('');
    expect(f.semanticElements).toEqual({ nav: 0, header: 0, main: 0, article: 0, section: 0, aside: 0, footer: 0 });
  });

  it('does not throw on malformed HTML (returns empty skeleton)', () => {
    expect(() => parseHtml('<<<', 'https://x.com')).not.toThrow();
    expect(() => parseHtml('', 'https://x.com')).not.toThrow();
    const f = parseHtml('<html><body><<<broken', 'https://x.com');
    expect(f.title).toBe('');
  });
});

describe('dom-parser — HN-shaped HTML (form + table + internal links)', () => {
  const html = `
    <html><head><title>Hacker News</title>
      <meta name="description" content="News for hackers">
    </head><body>
      <header><nav><a href="news">new</a> <a href="https://x.com/external">external</a></nav></header>
      <main>
        <form action="/search" method="GET" aria-label="search hn">
          <input name="q" type="text" required placeholder="search…"/>
        </form>
        <table>
          <thead><tr><th>rank</th><th>title</th><th>score</th></tr></thead>
          <tbody><tr><td>1</td><td>Story</td><td>42</td></tr><tr><td>2</td><td>Story 2</td><td>10</td></tr></tbody>
        </table>
        <button data-action="upvote" aria-label="upvote">▲</button>
      </main>
    </body></html>`;

  it('extracts title + description', () => {
    const f = parseHtml(html, 'https://news.ycombinator.com');
    expect(f.title).toBe('Hacker News');
    expect(f.description).toBe('News for hackers');
  });

  it('extracts forms with field schemas', () => {
    const f = parseHtml(html, 'https://news.ycombinator.com');
    expect(f.forms).toHaveLength(1);
    expect(f.forms[0]!.method).toBe('GET');
    expect(f.forms[0]!.action).toBe('https://news.ycombinator.com/search');
    expect(f.forms[0]!.fields[0]).toMatchObject({ name: 'q', type: 'text', required: true, placeholder: 'search…' });
    expect(f.forms[0]!.ariaLabel).toBe('search hn');
  });

  it('extracts tables with columns and row count', () => {
    const f = parseHtml(html, 'https://news.ycombinator.com');
    expect(f.tables).toHaveLength(1);
    expect(f.tables[0]!.columns).toEqual(['rank', 'title', 'score']);
    expect(f.tables[0]!.rowCount).toBe(2);
  });

  it('classifies links as internal vs external against baseUrl', () => {
    const f = parseHtml(html, 'https://news.ycombinator.com');
    const internal = f.links.filter((l) => l.isInternal);
    const external = f.links.filter((l) => !l.isInternal);
    expect(internal.length).toBe(1); // /news
    expect(external.length).toBe(1); // x.com/external
  });

  it('extracts buttons with data-action + aria-label', () => {
    const f = parseHtml(html, 'https://news.ycombinator.com');
    expect(f.buttons).toHaveLength(1);
    expect(f.buttons[0]).toMatchObject({ ariaLabel: 'upvote', dataAction: 'upvote' });
  });
});

describe('dom-parser — Wikipedia-shaped HTML (semantic + JSON-LD + microdata)', () => {
  const html = `
    <html><head><title>Article</title></head><body>
      <header></header><main>
        <article itemscope itemtype="https://schema.org/Article">
          <h1 itemprop="headline">Article Title</h1>
          <span itemprop="author">Jane</span>
        </article>
        <section><h2>Section</h2></section>
      </main><footer></footer>
      <script type="application/ld+json">{"@type":"Article","headline":"Article Title"}</script>
      <script type="application/ld+json">{ broken </script>
    </body></html>`;

  it('counts semantic elements', () => {
    const f = parseHtml(html, 'https://wiki.org');
    expect(f.semanticElements.header).toBe(1);
    expect(f.semanticElements.main).toBe(1);
    expect(f.semanticElements.article).toBe(1);
    expect(f.semanticElements.section).toBe(1);
    expect(f.semanticElements.footer).toBe(1);
  });

  it('parses valid JSON-LD and silently skips malformed', () => {
    const f = parseHtml(html, 'https://wiki.org');
    expect(f.jsonLd).toHaveLength(1);
    expect(f.jsonLd[0]).toMatchObject({ '@type': 'Article' });
  });

  it('extracts microdata items with itemprop fields', () => {
    const f = parseHtml(html, 'https://wiki.org');
    expect(f.microdata.length).toBeGreaterThanOrEqual(1);
    expect(f.microdata[0]).toMatchObject({ '@type': 'https://schema.org/Article', headline: 'Article Title', author: 'Jane' });
  });
});

describe('dom-parser — Twitter-SPA-shaped HTML (sparse, og-tags only)', () => {
  // Modern SPA: empty body but rich meta tags.
  const html = `
    <html><head>
      <title>Twitter</title>
      <meta property="og:type" content="website"/>
      <meta property="og:description" content="What's happening"/>
    </head><body><div id="root"></div></body></html>`;

  it('extracts og:type and og:description fallback for description', () => {
    const f = parseHtml(html, 'https://twitter.com');
    expect(f.title).toBe('Twitter');
    expect(f.ogType).toBe('website');
    expect(f.description).toBe(`What's happening`);
    // Sparse interactive surface is acceptable for SPA fixtures.
    expect(f.forms).toEqual([]);
    expect(f.buttons).toEqual([]);
  });
});

describe('dom-parser — Uniswap-SPA-shaped HTML (button without form)', () => {
  // No forms, no JSON-LD — but a single Connect button (typical web3 dApp)
  const html = `
    <html><head><title>Uniswap</title></head><body>
      <div id="root"></div>
      <button aria-label="connect wallet">Connect</button>
    </body></html>`;

  it('captures actionable buttons even when zero forms exist', () => {
    const f = parseHtml(html, 'https://app.uniswap.org');
    expect(f.forms).toEqual([]);
    expect(f.buttons.length).toBeGreaterThanOrEqual(1);
    expect(f.buttons[0]!.ariaLabel).toBe('connect wallet');
  });
});

describe('dom-parser — bounded iteration on adversarial HTML', () => {
  it('caps forms at MAX_FORMS even with 100 forms in the input', () => {
    const html = '<html><body>' + '<form action="/x"><input name="q"/></form>'.repeat(100) + '</body></html>';
    const f = parseHtml(html, 'https://x.com');
    expect(f.forms.length).toBeLessThanOrEqual(20); // MAX.forms
  });
});
