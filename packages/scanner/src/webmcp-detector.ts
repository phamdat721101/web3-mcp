/**
 * WebMCP detector — v0.2.5 PRD-L2.
 *
 * Closes Cause E (the paradoxical bug): the scanner now detects sites that
 * already implement the WebMCP API.
 *
 * Three detection sources, in priority order:
 *   - imperative      : `navigator.modelContext.registerTool({...})` in JS bundles
 *                       (regex first; acorn AST fallback for tricky cases).
 *   - declarative-form: `<form data-tool-name="..." data-tool-description="...">`
 *                       per Rachel Lee's WebMCP playlist + Chrome dev docs.
 *   - script-tag      : `<script type="application/webmcp+json">{tools:[...]}</script>`
 *                       (alternative declarative spec).
 *
 * Pure function. No I/O. Deterministic.
 *
 * SOLID:
 *   - SRP: WebMCP API detection only. DOM features stay in L1; tool translation in L3.
 *   - OCP: a new declarative shape is appending one matcher, not editing.
 *   - DIP: takes corpus + html as primitives; tests pass mock strings.
 */

import { parse as acornParse } from 'acorn';
import { simple as walkSimple } from 'acorn-walk';

export type WebMCPSource = 'imperative' | 'declarative-form' | 'script-tag';

export interface WebMCPCall {
  name: string;
  description?: string;
  hasInputSchema: boolean;
  source: WebMCPSource;
  /** ≤80 chars showing the matching context. `ast::<name>` when found via AST fallback. */
  evidence: string;
}

const IMPERATIVE_RE = /navigator\.(?:modelContext|webMCP)\.registerTool\s*\(\s*(\{[\s\S]*?\})\s*\)/g;
const DECLARATIVE_FORM_RE = /<form\b[^>]*\bdata-tool-name=["']([^"']+)["'][^>]*>/gi;
const DECLARATIVE_FORM_DESC_RE = /\bdata-tool-description=["']([^"']+)["']/i;
const SCRIPT_TAG_RE = /<script\b[^>]*\btype=["']application\/webmcp\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

const MAX_EVIDENCE_LEN = 80;
const MAX_CALLS = 50;
/** Default cap for AST parsing — overridable via env for known WebMCP-heavy sites. */
const AST_MAX_CHARS = Number(process.env.OPENX_AST_MAX_CHARS ?? 500_000);

/**
 * Detect WebMCP API calls in `corpus` (concatenated html + bundles) and `html` (raw).
 * Returns deduped `WebMCPCall[]` (first source wins on duplicate names).
 */
export function detectWebMCP(corpus: string, html: string): WebMCPCall[] {
  const calls: WebMCPCall[] = [];
  const seen = new Set<string>();

  detectImperativeRegex(corpus, calls, seen);
  // AST fallback — only when regex found <2 imperative calls AND corpus is small
  // enough to parse safely. Catches minified-but-still-parseable bundles where
  // `navigator.X.Y.registerTool` is AST-reachable but regex misses it.
  if (calls.filter((c) => c.source === 'imperative').length < 2) {
    detectImperativeAst(corpus, calls, seen);
  }
  detectDeclarativeForm(html, calls, seen);
  detectScriptTagManifest(html, calls, seen);

  return calls.slice(0, MAX_CALLS);
}

// --- imperative regex ----------------------------------------------------

function detectImperativeRegex(corpus: string, calls: WebMCPCall[], seen: Set<string>): void {
  IMPERATIVE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMPERATIVE_RE.exec(corpus))) {
    const argText = m[1] ?? '';
    const nameMatch = /\bname\s*:\s*['"`]([^'"`]+)['"`]/.exec(argText);
    if (!nameMatch) continue;
    const name = nameMatch[1]!;
    if (seen.has(name)) continue;
    seen.add(name);
    const descMatch = /\bdescription\s*:\s*['"`]([^'"`]+)['"`]/.exec(argText);
    calls.push({
      name,
      ...(descMatch ? { description: descMatch[1] } : {}),
      hasInputSchema: /\binputSchema\s*:/.test(argText),
      source: 'imperative',
      evidence: m[0].slice(0, MAX_EVIDENCE_LEN),
    });
  }
}

// --- imperative AST fallback (acorn-walk) ---------------------------------
// Triggered only when the regex found <2 imperative calls AND the corpus is
// small enough to AST-parse safely. Handles minified bundles where the regex
// misses (e.g. when args span lines weirdly) but the source is still parseable JS.

interface MaybeNamed { name?: string }
interface MaybeLiteral { value?: unknown }
interface AstCall {
  callee?: { type?: string; object?: { type?: string; object?: MaybeNamed; property?: MaybeNamed }; property?: MaybeNamed };
  arguments?: Array<{ type?: string; properties?: Array<{ key?: MaybeNamed; value?: MaybeLiteral }> }>;
}

function detectImperativeAst(corpus: string, calls: WebMCPCall[], seen: Set<string>): void {
  if (corpus.length > AST_MAX_CHARS) return;
  if (!/\bnavigator\.\w+\.registerTool\b/.test(corpus)) return;

  let ast: ReturnType<typeof acornParse>;
  try {
    ast = acornParse(corpus, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
    });
  } catch {
    return; // Not parseable — likely heavily minified; regex already tried
  }

  walkSimple(ast as never, {
    CallExpression(node) {
      const n = node as unknown as AstCall;
      const callee = n.callee;
      if (!callee || callee.type !== 'MemberExpression') return;
      const navObj = callee.object?.object;
      const ctxName = callee.object?.property?.name;
      const fn = callee.property?.name;
      if (navObj?.name !== 'navigator') return;
      if (ctxName !== 'modelContext' && ctxName !== 'webMCP') return;
      if (fn !== 'registerTool') return;
      const arg = n.arguments?.[0];
      if (!arg || arg.type !== 'ObjectExpression') return;
      const nameProp = arg.properties?.find((p) => p.key?.name === 'name');
      const descProp = arg.properties?.find((p) => p.key?.name === 'description');
      const schemaProp = arg.properties?.find((p) => p.key?.name === 'inputSchema');
      if (!nameProp) return;
      const name = String(nameProp.value?.value ?? '');
      if (!name || seen.has(name)) return;
      seen.add(name);
      calls.push({
        name,
        ...(descProp ? { description: String(descProp.value?.value ?? '') } : {}),
        hasInputSchema: !!schemaProp,
        source: 'imperative',
        evidence: `ast::${name}`,
      });
    },
  });
}

// --- declarative <form data-tool-name> -----------------------------------

function detectDeclarativeForm(html: string, calls: WebMCPCall[], seen: Set<string>): void {
  DECLARATIVE_FORM_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DECLARATIVE_FORM_RE.exec(html))) {
    const name = m[1]!;
    if (seen.has(name)) continue;
    seen.add(name);
    const descMatch = DECLARATIVE_FORM_DESC_RE.exec(m[0]);
    calls.push({
      name,
      ...(descMatch ? { description: descMatch[1] } : {}),
      hasInputSchema: true, // form fields ARE the input schema
      source: 'declarative-form',
      evidence: m[0].slice(0, MAX_EVIDENCE_LEN),
    });
  }
}

// --- <script type="application/webmcp+json"> -----------------------------

function detectScriptTagManifest(html: string, calls: WebMCPCall[], seen: Set<string>): void {
  SCRIPT_TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SCRIPT_TAG_RE.exec(html))) {
    let manifest: { tools?: Array<{ name?: string; description?: string; inputSchema?: object }> };
    try {
      manifest = JSON.parse(m[1] ?? '');
    } catch {
      continue;
    }
    if (!Array.isArray(manifest.tools)) continue;
    for (const tool of manifest.tools) {
      if (!tool.name || seen.has(tool.name)) continue;
      seen.add(tool.name);
      calls.push({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        hasInputSchema: !!tool.inputSchema,
        source: 'script-tag',
        evidence: `script-tag::${tool.name}`,
      });
    }
  }
}
