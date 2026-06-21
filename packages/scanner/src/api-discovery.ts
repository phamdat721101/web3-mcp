/**
 * API discovery — v0.2.6 PRD-L4.
 *
 * Probes well-known endpoints exposed by the site itself:
 *   - `/openapi.json` and `/.well-known/openapi.json` — full API surface, parsed
 *     directly into `GenericToolPrimitive[]` with input schemas + call templates.
 *     Deterministic, no LLM needed, confidence 0.95.
 *   - `/sitemap.xml` — top-N URLs surfaced for navigation hints + v0.3 crawler.
 *
 * Closes Cause C (SPA static-fetch returns empty HTML) for sites that publish a
 * machine-readable API surface — works on every modern Next.js / FastAPI /
 * NestJS / hono-zod-openapi / Cloudflare-Worker app that ships OpenAPI.
 *
 * SOLID:
 *   - SRP: discovery + deterministic translation. No LLM, no DOM walk.
 *   - OCP: adding GraphQL introspection or AsyncAPI is appending one probe + parser here.
 *   - DIP: `fetchText` is injected for tests; pure functions otherwise.
 *
 * Output is merged into `scan()`'s `genericTools` channel; deduplicated by tool
 * name (deterministic openapi wins on conflict with LLM-emitted tools).
 */

import type { GenericToolPrimitive, JSONSchema } from '@webmcp/shared';

export interface ApiDiscovery {
  /** OpenAPI-derived tools, ready to merge into genericTools. */
  tools: GenericToolPrimitive[];
  /** First N URLs from sitemap.xml. Useful for v0.3 crawler seed list. */
  sitemap?: string[];
}

/** Test seam — production passes the scanner's fetchText. */
export type FetchTextFn = (url: string, maxBytes?: number) => Promise<string>;

const OPENAPI_PATHS = ['/openapi.json', '/.well-known/openapi.json', '/api/openapi.json'] as const;
const SITEMAP_PATHS = ['/sitemap.xml'] as const;
const MAX_OPENAPI_BYTES = 1_000_000;
const MAX_SITEMAP_BYTES = 500_000;
const MAX_SITEMAP_URLS = 50;

export async function discoverApi(baseUrl: string, fetchText: FetchTextFn): Promise<ApiDiscovery> {
  const out: ApiDiscovery = { tools: [] };
  let origin: string;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return out;
  }

  // OpenAPI — first hit wins
  for (const path of OPENAPI_PATHS) {
    const txt = await fetchText(`${origin}${path}`, MAX_OPENAPI_BYTES).catch(() => '');
    if (!txt) continue;
    let spec: unknown;
    try { spec = JSON.parse(txt); } catch { continue; }
    if (!spec || typeof spec !== 'object') continue;
    const s = spec as { openapi?: unknown; swagger?: unknown };
    if (!s.openapi && !s.swagger) continue;
    out.tools = openapiToTools(spec as OpenApiSpec, baseUrl);
    break;
  }

  // Sitemap — additive, no failure
  for (const path of SITEMAP_PATHS) {
    const txt = await fetchText(`${origin}${path}`, MAX_SITEMAP_BYTES).catch(() => '');
    if (!txt || !txt.includes('<loc>')) continue;
    const urls: string[] = [];
    const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) && urls.length < MAX_SITEMAP_URLS) urls.push(m[1]!);
    if (urls.length) out.sitemap = urls;
    break;
  }

  return out;
}

// ---------- OpenAPI → GenericToolPrimitive[] -----------------------------

interface OpenApiParam { name: string; in: 'path' | 'query' | 'header' | 'cookie'; required?: boolean; schema?: JSONSchema; description?: string }
interface OpenApiOperation {
  operationId?: string;
  summary?: string;
  description?: string;
  parameters?: OpenApiParam[];
  requestBody?: { required?: boolean; content?: Record<string, { schema?: JSONSchema }> };
  responses?: Record<string, { content?: Record<string, { schema?: JSONSchema }> }>;
}
interface OpenApiSpec {
  openapi?: string;
  swagger?: string;
  info?: { title?: string };
  servers?: { url: string }[];
  paths?: Record<string, Record<string, OpenApiOperation>>;
}

const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch'] as const;
type Method = (typeof HTTP_METHODS)[number];

export function openapiToTools(spec: OpenApiSpec, baseUrl: string): GenericToolPrimitive[] {
  const out: GenericToolPrimitive[] = [];
  if (!spec.paths) return out;
  const baseFromSpec = pickServerBase(spec.servers, baseUrl);

  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const m of HTTP_METHODS) {
      const op = methods[m];
      if (!op || typeof op !== 'object') continue;
      const name = sanitizeName(op.operationId, m, path);
      const description = (op.summary ?? op.description ?? `${m.toUpperCase()} ${path}`).slice(0, 200);
      const inputSchema = buildInputSchema(op);
      const outputSchema = buildOutputSchema(op);
      const urlTemplate = `${baseFromSpec.replace(/\/$/, '')}${path}`;

      const tool: GenericToolPrimitive = {
        name,
        description,
        inputSchema,
        ...(outputSchema ? { outputSchema } : {}),
        semantics: m === 'get' ? 'read' : 'write',
        call: { method: methodForCall(m), urlTemplate },
        confidence: 0.95,
        source: 'structured-data',
        sourceEvidence: `openapi:${m.toUpperCase()} ${path}`.slice(0, 80),
        proposedPrice: { priceMicroUsdc: 0 },
      };
      out.push(tool);
    }
  }
  return out;
}

function pickServerBase(servers: { url: string }[] | undefined, fallback: string): string {
  const first = servers?.[0]?.url;
  if (!first) return new URL(fallback).origin;
  try { return new URL(first, fallback).toString(); } catch { return new URL(fallback).origin; }
}

function methodForCall(m: Method): NonNullable<GenericToolPrimitive['call']>['method'] {
  // GenericToolPrimitive call.method only allows GET/POST/PUT/DELETE; map PATCH→POST.
  return m === 'patch' ? 'POST' : (m.toUpperCase() as 'GET' | 'POST' | 'PUT' | 'DELETE');
}

function sanitizeName(operationId: string | undefined, method: Method, path: string): string {
  const raw = operationId && operationId.trim()
    ? operationId
    : `${method}-${path.replace(/[/{}]+/g, '-').replace(/^-+|-+$/g, '')}`;
  return raw
    .replace(/[_\s]+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 60) || 'tool';
}

function buildInputSchema(op: OpenApiOperation): JSONSchema {
  const properties: Record<string, JSONSchema> = {};
  const required: string[] = [];

  for (const p of op.parameters ?? []) {
    if (p.in === 'header' || p.in === 'cookie') continue;
    const schema: JSONSchema = p.schema ?? { type: 'string' };
    if (p.description) schema.description = p.description;
    properties[p.name] = schema;
    if (p.required) required.push(p.name);
  }

  // Merge requestBody fields when JSON content present
  const json = op.requestBody?.content?.['application/json']?.schema;
  if (json && typeof json === 'object') {
    if (json.properties) {
      for (const [k, v] of Object.entries(json.properties)) properties[k] = v as JSONSchema;
    }
    if (Array.isArray(json.required)) {
      for (const r of json.required) if (!required.includes(r)) required.push(r);
    }
  }

  const out: JSONSchema = { type: 'object', properties };
  if (required.length) out.required = required;
  return out;
}

function buildOutputSchema(op: OpenApiOperation): JSONSchema | undefined {
  const ok = op.responses?.['200'] ?? op.responses?.['201'] ?? op.responses?.['default'];
  return ok?.content?.['application/json']?.schema;
}
