/**
 * LLM analyze step — v0.2.5 PRD-L3.
 *
 * Translates pre-extracted features (DomFeatures from L1, WebMCPCall[] from L2,
 * raw bundle samples) into `GenericToolPrimitive[]`. Single locked SYSTEM_PROMPT;
 * provenance-validated output; deterministic fallback when LLM_PROVIDER unset.
 *
 * SOLID:
 *   - SRP: tool translation only. DOM parsing is L1; WebMCP detection is L2.
 *   - DIP: LlmProvider injected (Task 6 picks it up); tests pass mock provider + mock features.
 *   - Single source of truth: SOURCE_TYPES enum is read by both the prompt
 *     and the validator. No copy-paste.
 *
 * Shape change vs v0.2: AnalyzeInput now requires `domFeatures` + `webMCPCalls`
 * (added by `scan()` in Task 8). The 10-section corpus produces dramatically
 * different LLM input per site (closes Cause F).
 */

import { type GenericToolPrimitive, type LlmProvider, type ToolSource, WebMCPError, getLlmProvider } from '@webmcp/shared';
import { emptyDomFeatures, type DomFeatures } from './dom-parser.js';
import type { WebMCPCall } from './webmcp-detector.js';

/**
 * Single source of truth for tool-provenance source types.
 * Read by both the LLM SYSTEM_PROMPT (interpolated) and the validator (switch arms).
 * AGENTS.md "no copy-paste across modules" — adding a new source type is one edit here.
 */
const SOURCE_TYPES = [
  'existing-webmcp',
  'form',
  'button',
  'navigation',
  'table',
  'structured-data',
  'bundle-pattern',
] as const satisfies readonly ToolSource[];

const SYSTEM_PROMPT = `You are a WebMCP tool extractor.

Given a website's structured features (## Site / ## Structure / ## Existing WebMCP / ## Forms /
## Buttons / ## Navigation / ## Tables / ## Structured Data / ## Inputs / ## Bundles), return a
JSON array of tool primitives an agent can invoke.

PRIORITY ORDER (highest → lowest):
  1. ## Existing WebMCP   — preserve byte-identical; do NOT recreate
  2. ## Forms             — HTTP-callable with field schemas
  3. ## Buttons           — interactive surfaces with data-action / aria-label hints
  4. ## Navigation        — internal links the agent can route to
  5. ## Tables            — data surfaces (emit a "list-X" tool per table)
  6. ## Structured Data   — JSON-LD + microdata (emit "get-X" tools per @type)
  7. ## Bundles           — sampled JS for fallback pattern detection (lowest confidence)

OUTPUT each primitive MUST have:
  - name           : kebab-case, prefixed by category
  - description    : one sentence written for an agent
  - inputSchema    : JSON Schema draft-07 with required[] populated
  - outputSchema   : optional but encouraged
  - semantics      : "read" | "write" | "compute"
  - call           : { method, urlTemplate, bodyTemplate? } — or omit for client-side-only tools
  - source         : ${SOURCE_TYPES.map((s) => `"${s}"`).join(' | ')}
  - sourceEvidence : short snippet (≤80 chars) showing where it came from. MUST match
                     an actual signal from the input (validator drops mismatches).
  - confidence     : 0..1 (existing-webmcp 1.0 / form 0.95 / button 0.85 /
                     navigation 0.7 / table 0.6 / structured-data 0.6 / bundle-pattern 0.4)
  - proposedPrice  : { priceMicroUsdc: 0 | 1000 | 10000 | 100000, chainId?: 8453 }
                     (1000 = $0.001, 10000 = $0.01; default 0 for read tools, 1000 for write/compute)

PROVENANCE RULES (binding — output dropped if violated):
  - existing-webmcp : name MUST match an entry in ## Existing WebMCP exactly
  - form            : sourceEvidence MUST contain the form's action URL or method
  - button          : sourceEvidence MUST contain the button's text or aria-label
  - navigation      : sourceEvidence MUST contain a link href from ## Navigation
  - table           : sourceEvidence MUST contain a column name from ## Tables
  - structured-data : sourceEvidence MUST contain a @type from ## Structured Data
  - bundle-pattern  : lowest confidence; sourceEvidence describes the pattern matched

Output 0-15 tools per page. Quality > quantity. Return ONLY a JSON array, no fences, no prose.`;

export const MAX_INPUT_CHARS = 16_000; // ~5K tokens of compressed corpus (was 12K in v0.2)

export interface AnalyzeInput {
  url: string;
  html: string;
  /** First ~2KB of each fetched bundle, max 5. */
  scriptBundleSamples: string[];
  /** v0.2.5 — pre-extracted DOM features from L1. Optional for back-compat; scan() always provides. */
  domFeatures?: DomFeatures;
  /** v0.2.5 — pre-extracted WebMCP API calls from L2. Optional for back-compat; scan() always provides. */
  webMCPCalls?: WebMCPCall[];
}

/**
 * Extract `GenericToolPrimitive[]` via the configured LLM provider.
 * When LLM_PROVIDER is unset (or `provider === null`), falls back to the
 * deterministic synthesizer that emits per-DOM tools without any LLM call.
 */
export async function analyze(input: AnalyzeInput, provider?: LlmProvider | null): Promise<GenericToolPrimitive[]> {
  const dom = input.domFeatures ?? emptyDomFeatures();
  const webmcp = input.webMCPCalls ?? [];
  const llm = provider === null ? null : provider ?? getLlmProvider();
  if (!llm) return synthesizeWithoutLlm(dom, webmcp);
  const compressed = compressCorpus(input);
  const userMessage = `URL: ${input.url}\n\n--- Compressed corpus ---\n${compressed}`;
  return parseWithRetry(llm, userMessage, dom, webmcp);
}

async function parseWithRetry(
  llm: LlmProvider,
  userMessage: string,
  dom: DomFeatures,
  webmcp: WebMCPCall[],
): Promise<GenericToolPrimitive[]> {
  const first = await llm.complete({ system: SYSTEM_PROMPT, user: userMessage, maxTokens: 4096, temperature: 0.2 });
  const parsed = tryParse(first, dom, webmcp);
  if (parsed) return parsed;
  const retry = await llm.complete({
    system: SYSTEM_PROMPT + '\n\nReturn ONLY the JSON array. No prose, no fences, no markdown. Start with [ and end with ].',
    user: userMessage,
    maxTokens: 4096,
    temperature: 0,
  });
  return tryParse(retry, dom, webmcp) ?? [];
}

function tryParse(raw: string, dom: DomFeatures, webmcp: WebMCPCall[]): GenericToolPrimitive[] | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  let data: unknown;
  try { data = JSON.parse(cleaned); } catch { return null; }
  if (!Array.isArray(data)) return null;
  const out: GenericToolPrimitive[] = [];
  for (const item of data) {
    if (!isValidPrimitive(item, dom, webmcp)) continue;
    out.push(item);
  }
  return out;
}

/**
 * Validate shape + provenance. Drops tools whose `sourceEvidence` does not match
 * an actual signal in the corresponding extraction layer (closes LLM hallucination
 * side-channel that v0.2's shape-only check left open).
 *
 * Exported for unit tests; not part of the package's public API.
 */
export function isValidPrimitive(x: unknown, dom: DomFeatures, webmcp: WebMCPCall[]): x is GenericToolPrimitive {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;

  // Shape (v0.2 contract — unchanged)
  if (typeof o.name !== 'string') return false;
  if (!/^[a-z][a-z0-9-]*(?:[.-][a-z0-9-]+)*$/i.test(o.name)) return false;
  if (typeof o.description !== 'string') return false;
  if (typeof o.inputSchema !== 'object' || o.inputSchema === null) return false;
  if (!['read', 'write', 'compute'].includes(o.semantics as string)) return false;
  if (typeof o.confidence !== 'number') return false;

  // v0.2.5 — `source` is required and must be one of the SOURCE_TYPES enum values.
  const source = o.source as string;
  if (!(SOURCE_TYPES as readonly string[]).includes(source)) return false;

  // v0.2.5 — provenance must match an actual extracted signal.
  const evidence = String(o.sourceEvidence ?? '').toLowerCase();
  switch (source as ToolSource) {
    case 'existing-webmcp':
      // Tool name must match an existing WebMCPCall.
      return webmcp.some((w) => w.name === o.name);
    case 'form': {
      // Prefer action URL match (strong signal). Method ('GET'/'POST'/...) alone is too
      // weak (would match any URL string containing the method name). Fall back to
      // method-only check only when zero forms have an action attribute.
      const actions = dom.forms
        .map((f) => f.action ?? '')
        .filter(Boolean)
        .map((s) => s.toLowerCase());
      if (actions.length) return actions.some((s) => evidence.includes(s));
      const methods = dom.forms.map((f) => (f.method ?? 'GET').toLowerCase());
      return methods.some((s) => evidence.includes(s));
    }
    case 'button': {
      const buttonStrings = dom.buttons
        .flatMap((b) => [b.text, b.ariaLabel ?? '', b.dataAction ?? ''])
        .filter(Boolean)
        .map((s) => s.toLowerCase());
      return buttonStrings.some((s) => evidence.includes(s));
    }
    case 'navigation': {
      const linkStrings = dom.links
        .filter((l) => l.isInternal)
        .flatMap((l) => [l.href, l.text])
        .filter(Boolean)
        .map((s) => s.toLowerCase());
      return linkStrings.some((s) => evidence.includes(s));
    }
    case 'table': {
      const tableStrings = dom.tables
        .flatMap((t) => [t.caption ?? '', ...t.columns])
        .filter(Boolean)
        .map((s) => s.toLowerCase());
      return tableStrings.some((s) => evidence.includes(s));
    }
    case 'structured-data': {
      const sdStrings = [...dom.jsonLd, ...dom.microdata].map((sd) => JSON.stringify(sd).toLowerCase());
      return sdStrings.some((s) => s.includes(evidence) || (evidence.length >= 4 && evidence.includes(s.slice(0, 50))));
    }
    case 'bundle-pattern':
      // Lowest-confidence escape hatch; cap confidence at 0.5.
      return Number(o.confidence) <= 0.5;
  }
}

/**
 * Compress AnalyzeInput to ≤MAX_INPUT_CHARS chars of LLM-readable summary.
 *
 * 10 sections in priority order — emitting only those that have content so
 * the per-site signal varies with the site's actual structure.
 */
export function compressCorpus(input: AnalyzeInput): string {
  const dom = input.domFeatures ?? emptyDomFeatures();
  const webmcp = input.webMCPCalls ?? [];
  const chunks: string[] = [];

  // 1. Site identity (always non-empty for real sites; per-site varies)
  const idLines = [`url: ${input.url}`, `title: ${dom.title || '(none)'}`];
  if (dom.description) idLines.push(`description: ${dom.description}`);
  if (dom.ogType) idLines.push(`ogType: ${dom.ogType}`);
  chunks.push('## Site\n' + idLines.join('\n'));

  // 2. Semantic shape
  const semantic = Object.entries(dom.semanticElements)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k}: ${n}`)
    .join(', ');
  if (semantic) chunks.push('## Structure\n' + semantic);

  // 3. Existing WebMCP — HIGHEST PRIORITY (preserve, do NOT recreate)
  if (webmcp.length) {
    chunks.push(
      '## Existing WebMCP (preserve byte-identical; do NOT recreate)\n' +
        webmcp
          .map((w) => `- ${w.source}::${w.name}${w.description ? ` — ${w.description}` : ''}${w.hasInputSchema ? ' [has-schema]' : ''}`)
          .join('\n'),
    );
  }

  // 4. Forms (HTTP-callable; high confidence)
  if (dom.forms.length) {
    chunks.push(
      '## Forms (HTTP-callable)\n' +
        dom.forms
          .slice(0, 10)
          .map(
            (f) =>
              `- ${f.method ?? 'GET'} ${f.action ?? '?'} (fields: ${f.fields.map((x) => `${x.name}:${x.type}${x.required ? '!' : ''}`).join(', ')})`,
          )
          .join('\n'),
    );
  }

  // 5. Buttons with action hints
  const actionableButtons = dom.buttons.filter((b) => b.dataAction || b.onClick || b.ariaLabel);
  if (actionableButtons.length) {
    chunks.push(
      '## Buttons (with action hints)\n' +
        actionableButtons
          .slice(0, 15)
          .map((b) => `- [${b.text}]${b.dataAction ? ` data-action="${b.dataAction}"` : ''}${b.ariaLabel ? ` aria-label="${b.ariaLabel}"` : ''}`)
          .join('\n'),
    );
  }

  // 6. Navigation (internal links)
  const internalLinks = dom.links.filter((l) => l.isInternal);
  if (internalLinks.length) {
    chunks.push(
      '## Navigation\n' +
        internalLinks
          .slice(0, 20)
          .map((l) => `- ${l.href} :: ${l.text}${l.ariaLabel ? ` [${l.ariaLabel}]` : ''}`)
          .join('\n'),
    );
  }

  // 7. Tables (data surfaces)
  if (dom.tables.length) {
    chunks.push(
      '## Tables\n' +
        dom.tables
          .slice(0, 5)
          .map((t) => `- ${t.caption ?? '(unnamed)'}: cols=[${t.columns.join(', ')}] rows=${t.rowCount}`)
          .join('\n'),
    );
  }

  // 8. Structured data (JSON-LD + microdata)
  if (dom.jsonLd.length || dom.microdata.length) {
    const summary = JSON.stringify([...dom.jsonLd, ...dom.microdata]).slice(0, 1500);
    chunks.push('## Structured Data\n' + summary);
  }

  // 9. Inputs outside form (controlled-component React)
  if (dom.inputsOutsideForm.length) {
    chunks.push(
      '## Inputs (outside <form>)\n' +
        dom.inputsOutsideForm.slice(0, 10).map((i) => `- ${i.name}:${i.type}`).join('\n'),
    );
  }

  // 10. Bundle samples (lowest priority; for fallback pattern detection)
  if (input.scriptBundleSamples.length) {
    chunks.push(
      '## Bundles (sampled)\n' + input.scriptBundleSamples.map((s) => s.slice(0, 1500)).join('\n---\n'),
    );
  }

  return chunks.join('\n\n').slice(0, MAX_INPUT_CHARS);
}

export { WebMCPError }; // re-export for callers writing failure-injection tests


// --- Task 7: deterministic fallback when LLM unavailable -----------------

/**
 * Emit deterministic `GenericToolPrimitive[]` from L1 + L2 alone — no LLM required.
 *
 * Used when:
 *   - `LLM_PROVIDER` env is unset (e.g. local dev without API keys), OR
 *   - the LLM call throws (caller's `.catch(() => synthesizeWithoutLlm(dom, webmcp))`).
 *
 * Confidence ladder mirrors the SYSTEM_PROMPT:
 *   existing-webmcp 1.0 / form 0.95 / button 0.85 / table 0.7
 *
 * Produces uniform `source` + `sourceEvidence` shape so the v0.3 emitter and
 * v0.3 synthesize.dedupTools can treat it identically to LLM output.
 */
export function synthesizeWithoutLlm(dom: DomFeatures, webmcp: WebMCPCall[]): GenericToolPrimitive[] {
  const out: GenericToolPrimitive[] = [];

  // 1. Existing WebMCP — preserve all (highest priority)
  for (const w of webmcp) {
    out.push({
      name: w.name,
      description: w.description ?? `WebMCP tool detected via ${w.source}`,
      inputSchema: { type: 'object', properties: {}, required: [] },
      semantics: 'compute',
      source: 'existing-webmcp',
      sourceEvidence: w.evidence,
      confidence: 1.0,
      proposedPrice: { priceMicroUsdc: 0 },
    });
  }

  // 2. Forms → tools (one per form)
  for (const f of dom.forms.slice(0, 10)) {
    if (out.length >= MAX_FALLBACK_TOOLS) break;
    const isRead = (f.method ?? 'GET').toUpperCase() === 'GET';
    const verb = isRead ? 'search' : 'submit';
    const slug = slugify(f.action ?? f.id ?? 'form');
    out.push({
      name: `${verb}-${slug}`,
      description: `${verb.charAt(0).toUpperCase() + verb.slice(1)} via ${f.method ?? 'GET'} ${f.action ?? '(this page)'}`,
      inputSchema: {
        type: 'object',
        properties: Object.fromEntries(f.fields.map((x) => [x.name, { type: 'string', description: x.placeholder ?? '' }])),
        required: f.fields.filter((x) => x.required).map((x) => x.name),
      },
      semantics: isRead ? 'read' : 'write',
      ...(f.action ? { call: { method: f.method ?? 'GET', urlTemplate: f.action } } : {}),
      source: 'form',
      sourceEvidence: `${f.method ?? 'GET'} ${f.action ?? ''}`.trim().slice(0, 80),
      confidence: 0.95,
      proposedPrice: { priceMicroUsdc: isRead ? 0 : 1000 },
    });
  }

  // 3. Tables → list-X tools
  for (const t of dom.tables.slice(0, 3)) {
    if (out.length >= MAX_FALLBACK_TOOLS) break;
    if (!t.columns.length) continue;
    out.push({
      name: `list-${slugify(t.caption ?? t.columns[0]!)}`,
      description: `List items from table with columns ${t.columns.join(', ')}`,
      inputSchema: { type: 'object', properties: {}, required: [] },
      outputSchema: {
        type: 'array',
        items: { type: 'object', properties: Object.fromEntries(t.columns.map((c) => [c, { type: 'string' }])) },
      },
      semantics: 'read',
      source: 'table',
      sourceEvidence: `table[${t.columns.slice(0, 3).join(',')}]`.slice(0, 80),
      confidence: 0.7,
      proposedPrice: { priceMicroUsdc: 0 },
    });
  }

  // 4. Buttons with data-action → action tools
  for (const b of dom.buttons.filter((x) => x.dataAction).slice(0, 5)) {
    if (out.length >= MAX_FALLBACK_TOOLS) break;
    out.push({
      name: b.dataAction!,
      description: `Action triggered by button "${b.text}"${b.ariaLabel ? ` (${b.ariaLabel})` : ''}`,
      inputSchema: { type: 'object', properties: {}, required: [] },
      semantics: 'write',
      source: 'button',
      sourceEvidence: `[${b.text}]`.slice(0, 80),
      confidence: 0.85,
      proposedPrice: { priceMicroUsdc: 1000 },
    });
  }

  // 5. Navigation → goto-X tools (internal links the agent can route to).
  // SPA static-HTML often surfaces nothing else, so this is the floor that
  // keeps the result non-empty when forms/tables/aria-actions are absent.
  const seenNames = new Set(out.map((t) => t.name));
  for (const l of dom.links.filter((x) => x.isInternal).slice(0, 8)) {
    if (out.length >= MAX_FALLBACK_TOOLS) break;
    const label = (l.text || l.ariaLabel || l.href).trim();
    if (!label || !l.href) continue;
    const name = `goto-${slugify(l.href)}`;
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    out.push({
      name,
      description: `Navigate to "${label}" (${l.href})`,
      inputSchema: { type: 'object', properties: {}, required: [] },
      semantics: 'read',
      ...(l.href.startsWith('http') ? { call: { method: 'GET', urlTemplate: l.href } } : {}),
      source: 'navigation',
      sourceEvidence: `${l.href} ${label}`.toLowerCase().slice(0, 80),
      confidence: 0.7,
      proposedPrice: { priceMicroUsdc: 0 },
    });
  }

  // 6. Structured data → get-X tools per @type (JSON-LD + microdata).
  for (const sd of [...dom.jsonLd, ...dom.microdata].slice(0, 5)) {
    if (out.length >= MAX_FALLBACK_TOOLS) break;
    const rec = sd as Record<string, unknown>;
    const t = rec['@type'] ?? rec.type;
    if (typeof t !== 'string' || !t) continue;
    const name = `get-${slugify(t)}`;
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    out.push({
      name,
      description: `Get the ${t} record described on this page`,
      inputSchema: { type: 'object', properties: {}, required: [] },
      semantics: 'read',
      source: 'structured-data',
      sourceEvidence: JSON.stringify({ '@type': t }).toLowerCase().slice(0, 80),
      confidence: 0.6,
      proposedPrice: { priceMicroUsdc: 0 },
    });
  }

  // 7. Buttons without data-action → action tools from text/aria-label.
  // Lower confidence than the data-action path; elastic against the overall
  // MAX_FALLBACK_TOOLS cap (no inner slice — let dedup filter raw duplicates
  // so filter-chip-heavy SPAs don't waste budget on repeated "All" buttons).
  for (const b of dom.buttons.filter((x) => !x.dataAction && (x.ariaLabel || x.text))) {
    if (out.length >= MAX_FALLBACK_TOOLS) break;
    const label = ((b.ariaLabel || b.text) ?? '').trim();
    if (!label) continue;
    const name = slugify(label);
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    out.push({
      name,
      description: `Trigger "${label}"`,
      inputSchema: { type: 'object', properties: {}, required: [] },
      semantics: 'write',
      source: 'button',
      sourceEvidence: `[${label}]`.toLowerCase().slice(0, 80),
      confidence: 0.7,
      proposedPrice: { priceMicroUsdc: 0 },
    });
  }

  return out;
}

const MAX_FALLBACK_TOOLS = 15;

function slugify(s: string): string {
  // For URL-like / path-like inputs, prefer the last meaningful segment.
  const lastSegment = s.split(/[/?#]/).filter(Boolean).pop() ?? s;
  return lastSegment.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'unnamed';
}
