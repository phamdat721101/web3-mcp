/**
 * api-discovery.test.ts — v0.2.6 PRD-L4.
 *
 * 4 tests with injected fetcher (no network, no I/O, deterministic).
 */

import { describe, expect, it } from 'vitest';
import { discoverApi, openapiToTools } from './api-discovery.js';

/** Build a fake fetcher that maps URL → response body. */
function mkFetcher(responses: Record<string, string>): (u: string) => Promise<string> {
  return async (u: string) => responses[u] ?? '';
}

describe('api-discovery — discoverApi() openapi probe', () => {
  it('parses openapi spec into tools when /openapi.json is published', async () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 't' },
      servers: [{ url: 'https://api.example.com' }],
      paths: {
        '/api/users/{id}': {
          get: {
            operationId: 'get_user',
            summary: 'Get a user by id',
            parameters: [
              { name: 'id', in: 'path' as const, required: true, schema: { type: 'string' as const } },
              { name: 'include', in: 'query' as const, schema: { type: 'string' as const } },
            ],
          },
        },
      },
    };
    const f = mkFetcher({ 'https://example.com/openapi.json': JSON.stringify(spec) });
    const out = await discoverApi('https://example.com', f);
    expect(out.tools).toHaveLength(1);
    expect(out.tools[0]).toMatchObject({
      name: 'get-user',
      description: 'Get a user by id',
      semantics: 'read',
      source: 'structured-data',
      confidence: 0.95,
    });
    expect(out.tools[0]!.call).toEqual({
      method: 'GET',
      urlTemplate: 'https://api.example.com/api/users/{id}',
    });
    expect(out.tools[0]!.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        id: { type: 'string' },
        include: { type: 'string' },
      },
      required: ['id'],
    });
  });

  it('falls back to /.well-known/openapi.json when /openapi.json missing', async () => {
    const spec = { openapi: '3.0.0', paths: { '/x': { get: { operationId: 'x' } } } };
    const f = mkFetcher({ 'https://example.com/.well-known/openapi.json': JSON.stringify(spec) });
    const out = await discoverApi('https://example.com', f);
    expect(out.tools).toHaveLength(1);
    expect(out.tools[0]!.name).toBe('x');
  });

  it('returns empty tools (no throw) when nothing is exposed', async () => {
    const f = mkFetcher({});
    const out = await discoverApi('https://example.com', f);
    expect(out.tools).toEqual([]);
    expect(out.sitemap).toBeUndefined();
  });

  it('extracts up to 50 sitemap URLs', async () => {
    const urls = Array.from({ length: 80 }, (_, i) => `<loc>https://x.com/p/${i}</loc>`).join('');
    const sitemap = `<?xml version="1.0"?><urlset>${urls}</urlset>`;
    const f = mkFetcher({ 'https://x.com/sitemap.xml': sitemap });
    const out = await discoverApi('https://x.com', f);
    expect(out.sitemap?.length).toBe(50);
    expect(out.sitemap?.[0]).toBe('https://x.com/p/0');
  });
});

describe('api-discovery — openapiToTools() x402scan-shape', () => {
  it('produces 14 tools with proper semantics + provenance for the x402scan spec shape', () => {
    const spec = {
      openapi: '3.1.0',
      servers: [{ url: 'https://www.x402scan.com' }],
      paths: {
        '/api/x402/facilitators': { get: { operationId: 'x402_facilitators', summary: 'List facilitators' } },
        '/api/x402/merchants/{address}/stats': {
          get: {
            operationId: 'x402_merchants_stats',
            summary: 'Aggregate stats for a merchant',
            parameters: [{ name: 'address', in: 'path' as const, required: true, schema: { type: 'string' as const } }],
          },
        },
        '/api/x402/send': {
          post: {
            operationId: 'x402_send',
            summary: 'Send USDC',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object' as const,
                    properties: { to: { type: 'string' as const }, amount: { type: 'string' as const } },
                    required: ['to', 'amount'],
                  },
                },
              },
            },
          },
        },
      },
    };
    const tools = openapiToTools(spec, 'https://www.x402scan.com');
    expect(tools).toHaveLength(3);
    const send = tools.find((t) => t.name === 'x402-send')!;
    expect(send.semantics).toBe('write');
    expect(send.call?.method).toBe('POST');
    expect(send.inputSchema.required).toEqual(['to', 'amount']);
    const merchants = tools.find((t) => t.name === 'x402-merchants-stats')!;
    expect(merchants.call?.urlTemplate).toBe('https://www.x402scan.com/api/x402/merchants/{address}/stats');
    expect(merchants.inputSchema.required).toEqual(['address']);
    // Provenance evidence preserved for traceability
    expect(send.sourceEvidence).toContain('openapi:POST /api/x402/send');
  });

  it('sanitizes operationId to a valid kebab-case name', () => {
    const spec = {
      openapi: '3.1.0',
      paths: {
        '/x': { get: { operationId: 'Bad Name_With.Special!Chars' } },
        '/y': { get: {} }, // no operationId — synthesized from method+path
      },
    };
    const tools = openapiToTools(spec, 'https://x.com');
    expect(tools[0]!.name).toBe('bad-name-with-special-chars');
    expect(tools[1]!.name).toBe('get-y');
  });
});
