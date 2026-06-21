import { describe, expect, it } from 'vitest';
import { allPrimitives } from '../primitives/index.js';
import {
  buildManifest,
  emitBrowserBundle,
  emitBundle,
  emitDeploymentReadme,
  emitMCPServer,
  emitWellKnown,
} from './index.js';

describe('emitter · buildManifest', () => {
  const manifest = buildManifest(allPrimitives, {
    serverName: 'test-mcp',
    serverDescription: 'unit test',
  });

  it('manifest contains all 20 catalog tools', () => {
    expect(manifest.tools.length).toBe(20);
    expect(manifest.tools.find((t) => t.name === 'payment.x402')?.serverCompatible).toBe(true);
    expect(manifest.tools.find((t) => t.name === 'wallet.connect')?.serverCompatible).toBe(false);
  });

  it('manifest with includeBrowserStubs=false drops browser-only tools', () => {
    const m2 = buildManifest(allPrimitives, {
      serverName: 'srv',
      serverDescription: '',
      includeBrowserStubs: false,
    });
    expect(m2.tools.map((t) => t.name).sort()).toEqual(['payment.x402', 'reputation.read']);
  });

  it('monetize map attaches per-tool pricing', () => {
    const m3 = buildManifest(allPrimitives, {
      serverName: 'paid-mcp',
      serverDescription: '',
      monetize: { 'payment.x402': { priceMicroUsdc: 10_000, payTo: '0xabc' } },
    });
    const tool = m3.tools.find((t) => t.name === 'payment.x402')!;
    expect(tool.monetize?.priceMicroUsdc).toBe(10_000);
    expect(tool.monetize?.payTo).toBe('0xabc');
  });
});

describe('emitter · emitMCPServer', () => {
  const manifest = buildManifest(allPrimitives, {
    serverName: 'test-mcp',
    serverDescription: 'unit test',
  });

  it('produces valid TypeScript with MCP SDK imports + honesty wrapper', () => {
    const src = emitMCPServer(manifest);
    expect(src).toContain("from '@modelcontextprotocol/sdk/server/index.js'");
    expect(src).toContain('ListToolsRequestSchema');
    expect(src).toContain('CallToolRequestSchema');
    expect(src).toContain('"name": "test-mcp"');
    // honesty envelope is unconditional
    expect(src).toContain("status: 'ok'");
    expect(src).toContain("status: 'error'");
    expect(src).toContain('error_proof');
  });

  it('emits paidTool import comment when any tool has monetize.priceMicroUsdc > 0', () => {
    const m2 = buildManifest(allPrimitives, {
      serverName: 'paid',
      serverDescription: '',
      monetize: { 'payment.x402': { priceMicroUsdc: 1000, payTo: '0xabc' } },
    });
    const src = emitMCPServer(m2);
    expect(src).toContain('// import { paidTool, createPaidMcpServer }');
  });

  it('does NOT emit paidTool import comment when no tool is monetized', () => {
    const src = emitMCPServer(manifest);
    expect(src).not.toContain('// import { paidTool, createPaidMcpServer }');
  });
});

describe('emitter · emitWellKnown', () => {
  const manifest = buildManifest(allPrimitives, { serverName: 'test', serverDescription: '' });

  it('emits valid JSON without signature when none provided', () => {
    const wk = emitWellKnown(manifest);
    const parsed = JSON.parse(wk) as Record<string, unknown>;
    expect(parsed.name).toBe('test');
    expect(parsed.signature).toBeUndefined();
  });

  it('embeds signature + pubkey when provided', () => {
    const wk = emitWellKnown(manifest, { signature: 'aabbcc', pubkey: 'deadbeef' });
    const parsed = JSON.parse(wk) as Record<string, unknown>;
    expect(parsed.signature).toBe('aabbcc');
    expect(parsed.pubkey).toBe('deadbeef');
  });
});

describe('emitter · emitBrowserBundle', () => {
  const manifest = buildManifest(allPrimitives, { serverName: 'test', serverDescription: '' });

  it('produces an IIFE that uses navigator.webMCP', () => {
    const js = emitBrowserBundle(manifest);
    expect(js).toContain('navigator');
    expect(js).toContain('webMCP');
    expect(js).toContain('registerTool');
    expect(js.startsWith('// AUTO-GENERATED')).toBe(true);
  });
});

describe('emitter · emitDeploymentReadme', () => {
  const manifest = buildManifest(allPrimitives, { serverName: 'test', serverDescription: 'desc' });

  it('Mode A README mentions sign + DNS-TXT', () => {
    const md = emitDeploymentReadme(manifest, { mode: 'self-host', domain: 'alex.com' });
    expect(md).toContain('Mode A');
    expect(md).toContain('npx web3-webmcp sign alex.com');
    expect(md).toContain('100%');
  });

  it('Mode B README mentions hosted proxy + 90/10', () => {
    const md = emitDeploymentReadme(manifest, {
      mode: 'hosted-proxy',
      domain: 'alex.com',
      hostedEndpoint: 'https://mcp-host.phamnim.dev/alex.com',
    });
    expect(md).toContain('Mode B');
    expect(md).toContain('mcp-host.phamnim.dev/alex.com');
    expect(md).toContain('90%');
    expect(md).toContain('10%');
  });
});

describe('emitter · emitBundle', () => {
  const manifest = buildManifest(allPrimitives, { serverName: 'test', serverDescription: '' });

  it('returns all 4 files as non-empty strings', () => {
    const bundle = emitBundle({ manifest, mode: 'self-host', domain: 'test.com' });
    expect(bundle.wellKnown.length).toBeGreaterThan(50);
    expect(bundle.browserBundle.length).toBeGreaterThan(50);
    expect(bundle.server.length).toBeGreaterThan(200);
    expect(bundle.readme.length).toBeGreaterThan(50);
  });

  it('Mode B bundle README references hostedEndpoint', () => {
    const bundle = emitBundle({
      manifest,
      mode: 'hosted-proxy',
      domain: 'alex.com',
      hostedEndpoint: 'https://x.example.com',
    });
    expect(bundle.readme).toContain('https://x.example.com');
  });
});

// ----- v0.3 agent-guidance emit tests -----
import { emitWorkflows, emitDecisionTree, emitAgentBriefing, emitSitemap } from './index.js';

const mkGraph = (overrides: Partial<Record<string, unknown>> = {}): never =>
  ({
    version: 'v0.3',
    url: 'https://x.com',
    runId: 'r1',
    crawledAt: '2026-06-22T00:00:00Z',
    pages: [
      { url: 'https://x.com/', title: 'Home', depth: 0 },
      { url: 'https://x.com/p', title: 'Products', depth: 1 },
    ],
    tools: [
      {
        name: 'search',
        description: 'Search products',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        semantics: 'read',
        appearsOnPages: ['https://x.com/', 'https://x.com/p'],
        confidence: 0.9,
      },
    ],
    workflows: [
      {
        name: 'browse-and-buy',
        description: 'Browse then buy',
        triggerIntent: 'user wants to buy',
        steps: [{ page: 'https://x.com/', tool: 'search', rationale: 'find item' }],
      },
    ],
    decisions: [{ if: 'user asks for product', then: ['browse-and-buy'], rationale: 'most cases' }],
    briefing: '## Site Purpose\nA shop.\n## Key Workflows\nbrowse-and-buy\n## Tool Catalog\nsearch\n## Decision Tree\n...\n## Limitations\nNone\n## Trust\nUnsigned',
    stats: { pagesCount: 2, toolsCount: 1, workflowsCount: 1, llmTokensUsed: 1500 },
    ...overrides,
  } as never);

describe('emitter · v0.3 agent-guidance helpers', () => {
  it('emitWorkflows produces valid JSON with workflows[] containing trigger_intent + steps', () => {
    const json = JSON.parse(emitWorkflows(mkGraph()));
    expect(json.version).toBe('v0.3');
    expect(json.site_url).toBe('https://x.com');
    expect(json.workflows[0]).toMatchObject({ name: 'browse-and-buy', trigger_intent: 'user wants to buy' });
    expect(json.workflows[0].steps).toHaveLength(1);
  });

  it('emitDecisionTree produces markdown with ## If: / Then: / Rationale: per branch', () => {
    const md = emitDecisionTree(mkGraph());
    expect(md).toContain('# Decision Tree — https://x.com');
    expect(md).toContain('## If: user asks for product');
    expect(md).toContain('**Then:** browse-and-buy');
    expect(md).toContain('**Rationale:** most cases');
  });

  it('emitAgentBriefing wraps briefing in metadata header + caps at 16000 chars', () => {
    const long = mkGraph({ briefing: 'x'.repeat(20_000) });
    const out = emitAgentBriefing(long);
    expect(out).toContain('Agent briefing for https://x.com');
    expect(out).toContain('Run ID: r1');
    expect(out).toContain('_[truncated]_');
    expect(out.length).toBeLessThan(16_500);
  });

  it('emitSitemap produces JSON with pages cross-referencing tools', () => {
    const json = JSON.parse(emitSitemap(mkGraph()));
    expect(json.pages[0].url).toBe('https://x.com/');
    expect(json.pages[0].tools).toEqual(['search']);
    expect(json.tools[0].appears_on_pages).toEqual(['https://x.com/', 'https://x.com/p']);
    expect(json.stats.workflowsCount).toBe(1);
  });

  it('emitBundle dual-path: returns 4 fields without siteGraph; 8 fields with siteGraph', () => {
    const m = buildManifest(allPrimitives, { serverName: 'x', serverDescription: '' });
    const v02 = emitBundle({ manifest: m, mode: 'self-host' });
    expect(Object.keys(v02).sort()).toEqual(['browserBundle', 'readme', 'server', 'wellKnown']);
    const v03 = emitBundle({ manifest: m, mode: 'self-host', siteGraph: mkGraph() });
    expect(Object.keys(v03).sort()).toEqual(
      ['agentBriefing', 'browserBundle', 'decisionTree', 'readme', 'server', 'sitemap', 'wellKnown', 'workflows'],
    );
    expect(v03.readme).toContain('v0.3 Agent Guidance');
  });
});


describe('emitMCPServer — v0.2.5 existing-webmcp preservation comment', () => {
  it('emits a "preserved from site\'s existing WebMCP" comment for tools with extractedFrom=imperative', () => {
    const manifest = buildManifest(allPrimitives, { serverName: 'x', serverDescription: '' });
    // Mark one tool as preserved from imperative source.
    const m2 = {
      ...manifest,
      tools: manifest.tools.map((t, i) => (i === 0 ? { ...t, extractedFrom: 'imperative' as const } : t)),
    };
    const src = emitMCPServer(m2);
    expect(src).toContain("preserved from site's existing WebMCP");
    expect(src).toContain(`//   - ${m2.tools[0]!.name}`);
  });

  it('emits no preservation comment when no tools are imperative-source', () => {
    const manifest = buildManifest(allPrimitives, { serverName: 'x', serverDescription: '' });
    const src = emitMCPServer(manifest);
    expect(src).not.toContain('preserved from');
  });
});
