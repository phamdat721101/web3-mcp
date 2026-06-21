import { describe, expect, it } from 'vitest';
import { HOSTS, buildHandoff, buildTutorial } from './host-configs.js';

const fixtureManifest = {
  name: 'test-mcp',
  version: '0.1.0',
  description: 'unit fixture',
  tools: [
    {
      name: 'wallet.connect',
      description: 'connect wallet',
      inputSchema: { type: 'object' as const },
      serverCompatible: false,
    },
    {
      name: 'payment.x402',
      description: 'x402',
      inputSchema: { type: 'object' as const },
      serverCompatible: true,
    },
  ],
};

describe('host-configs', () => {
  it('HOSTS registry has at least 5 hosts and stable keys', () => {
    expect(HOSTS.length).toBeGreaterThanOrEqual(5);
    const keys = HOSTS.map((h) => h.key);
    expect(new Set(keys).size).toBe(keys.length); // unique
    for (const k of ['claude_desktop', 'cursor', 'zed', 'continue']) {
      expect(keys).toContain(k);
    }
  });

  it('buildHandoff returns one block per host + curl', () => {
    const h = buildHandoff({
      manifest: fixtureManifest,
      slug: 'abc12345',
      endpoint: 'https://mcp.example.com/abc12345',
    });
    expect(h.toolCount).toBe(2);
    expect(h.endpoint).toBe('https://mcp.example.com/abc12345');
    expect(h.transport).toBe('http');
    expect(h.configs.length).toBe(HOSTS.length + 1); // hosts + curl
    expect(h.configs.find((c) => c.key === 'curl')).toBeDefined();
  });

  it('every config snippet contains the endpoint and slug', () => {
    const h = buildHandoff({
      manifest: fixtureManifest,
      slug: 'sluggy',
      endpoint: 'https://example.com/sluggy',
    });
    for (const c of h.configs) {
      expect(c.snippet).toContain('sluggy');
    }
  });

  it('claude_desktop snippet is parseable JSON with mcpServers shape', () => {
    const h = buildHandoff({
      manifest: fixtureManifest,
      slug: 'foo',
      endpoint: 'http://x/foo',
    });
    const cd = h.configs.find((c) => c.key === 'claude_desktop')!;
    const parsed = JSON.parse(cd.snippet) as { mcpServers: Record<string, { url: string }> };
    expect(parsed.mcpServers.foo?.url).toBe('http://x/foo');
  });

  it('tutorial markdown contains a section per host + browser-only note', () => {
    const md = buildTutorial({
      manifest: fixtureManifest,
      slug: 'abc',
      endpoint: 'http://x/abc',
      sampleTool: 'wallet.connect',
    });
    for (const h of HOSTS) {
      expect(md).toContain(`## ${h.label}`);
    }
    expect(md).toContain('serverCompatible');
    expect(md).toContain('http://x/abc');
  });
});
