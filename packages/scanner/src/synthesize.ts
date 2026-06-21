/**
 * Site-graph synthesizer — v0.3 PRD-A2.
 *
 * Pure function: CrawlResult → SiteGraph. ONE LLM call per crawl (cost-optimal).
 * Dedupes tools across pages, extracts workflows, synthesizes a decision tree,
 * produces a ≤4K-token agent briefing.
 *
 * Types inlined (consumed by api + emitter; re-exported via scanner/index.ts).
 *
 * SOLID: SRP — synthesis only. DIP — LlmProvider injected via opts. Pure: no
 * I/O, no DB. ≤ 250 LOC.
 */

import type { GenericToolPrimitive, JSONSchema, LlmProvider } from '@webmcp/shared';
import { getLlmProvider } from '@webmcp/shared';
import type { CrawlResult, PageScan } from './crawler.js';

export interface ToolEntry extends GenericToolPrimitive {
  appearsOnPages: string[];
}

export interface Workflow {
  name: string;
  description: string;
  triggerIntent: string;
  steps: { page: string; tool: string; rationale: string }[];
  estimatedDurationSeconds?: number;
}

export interface DecisionBranch {
  if: string;
  then: string[];
  rationale: string;
}

export interface SiteGraph {
  version: 'v0.3';
  url: string;
  runId: string;
  crawledAt: string;
  pages: { url: string; title: string; depth: number }[];
  tools: ToolEntry[];
  workflows: Workflow[];
  decisions: DecisionBranch[];
  briefing: string;
  stats: {
    pagesCount: number;
    toolsCount: number;
    workflowsCount: number;
    llmTokensUsed: number;
  };
}

export interface SynthesizeOpts {
  llmProvider?: LlmProvider | null;
  maxBriefingChars?: number; // 4K tokens ≈ 16K chars
}

const MAX_BRIEFING_CHARS_DEFAULT = 16_000;

const SYNTHESIS_SYSTEM_PROMPT = `You are a Site Graph Synthesizer. Given a multi-page crawl summary
(per-page titles + URL + tool catalog), produce three artifacts:

1. WORKFLOWS — multi-step sequences (1-5 workflows; 2-5 steps each). Each step references
   a real page URL + a real tool.name from the catalog and includes a brief rationale.
2. DECISIONS — 3-5 branches mapping user intent to a sequence of workflow.name OR tool.name.
   Format: { "if": "<intent>", "then": [<names>], "rationale": "<why>" }.
3. BRIEFING — markdown ≤4000 tokens (~16000 chars) with these required sections in order:
   ## Site Purpose / ## Key Workflows / ## Tool Catalog / ## Decision Tree / ## Limitations / ## Trust.
   Front-load the most useful info. Audience: an LLM agent loading this as in-context guidance.

Output a single JSON object with shape:
  { "workflows": [...], "decisions": [...], "briefing": "<markdown>" }
Return ONLY this JSON. No prose. No fences. Start with { and end with }.`;

export function dedupTools(pages: PageScan[]): ToolEntry[] {
  const map = new Map<string, ToolEntry>();
  for (const page of pages) {
    for (const tool of page.genericTools) {
      const key = `${tool.name}::${tool.call?.urlTemplate ?? ''}`;
      const existing = map.get(key);
      if (existing) {
        if (!existing.appearsOnPages.includes(page.url)) existing.appearsOnPages.push(page.url);
        existing.confidence = Math.max(existing.confidence, tool.confidence);
        // v0.2.5 — when the new tool is sourced from existing-webmcp and the
        // existing entry isn't, promote: prefer the imperative manifest entry
        // so the v0.3 emit extends the site's existing tool instead of rebuilding.
        if (tool.source === 'existing-webmcp' && existing.source !== 'existing-webmcp') {
          existing.source = tool.source;
          existing.sourceEvidence = tool.sourceEvidence;
          existing.description = tool.description;
        }
      } else {
        map.set(key, { ...tool, appearsOnPages: [page.url] });
      }
    }
  }
  return [...map.values()].sort((a, b) => b.confidence - a.confidence);
}

export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4);
}

function buildPrompt(crawl: CrawlResult, tools: ToolEntry[]): string {
  const pages = crawl.pages.map((p) => `- ${p.url} :: ${p.title || '(no title)'} :: tools=${p.genericTools.map((t) => t.name).join(',') || '-'}`).join('\n');
  const cat = tools
    .slice(0, 30)
    .map((t) => `- ${t.name} (${t.semantics}) :: ${t.description.slice(0, 120)} :: appearsOnPages=${t.appearsOnPages.length}`)
    .join('\n');
  return `URL: ${crawl.url}\n\n## Pages crawled\n${pages}\n\n## Tool catalog (deduped)\n${cat || '(empty)'}`;
}

interface SynthesisOutput {
  workflows: Workflow[];
  decisions: DecisionBranch[];
  briefing: string;
}

function tryParseSynthesis(raw: string, validNames: { tools: Set<string>; workflows: Set<string> }): SynthesisOutput | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  let data: unknown;
  try {
    data = JSON.parse(cleaned);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const o = data as Record<string, unknown>;
  if (!Array.isArray(o.workflows) || !Array.isArray(o.decisions) || typeof o.briefing !== 'string') return null;

  const workflows: Workflow[] = [];
  for (const w of o.workflows.slice(0, 5)) {
    if (!w || typeof w !== 'object') continue;
    const wo = w as Record<string, unknown>;
    if (typeof wo.name !== 'string' || !Array.isArray(wo.steps)) continue;
    const steps = wo.steps
      .filter((s): s is { page: unknown; tool: unknown; rationale?: unknown } => !!s && typeof s === 'object')
      .map((s) => ({ page: String(s.page ?? ''), tool: String(s.tool ?? ''), rationale: String(s.rationale ?? '') }))
      .filter((s) => s.tool && validNames.tools.has(s.tool));
    if (steps.length < 1 || steps.length > 8) continue;
    workflows.push({
      name: wo.name,
      description: String(wo.description ?? ''),
      triggerIntent: String(wo.triggerIntent ?? wo.trigger_intent ?? ''),
      steps,
      ...(typeof wo.estimatedDurationSeconds === 'number' ? { estimatedDurationSeconds: wo.estimatedDurationSeconds } : {}),
    });
    validNames.workflows.add(wo.name);
  }

  const decisions: DecisionBranch[] = [];
  for (const d of o.decisions.slice(0, 8)) {
    if (!d || typeof d !== 'object') continue;
    const dd = d as Record<string, unknown>;
    if (typeof dd.if !== 'string' || !Array.isArray(dd.then)) continue;
    const then = dd.then.map(String).filter((n) => validNames.tools.has(n) || validNames.workflows.has(n));
    if (!then.length) continue;
    decisions.push({ if: dd.if, then, rationale: String(dd.rationale ?? '') });
  }

  return { workflows, decisions, briefing: o.briefing };
}

export function fallbackSiteGraph(crawl: CrawlResult, reason = 'LLM unavailable'): SiteGraph {
  const tools = dedupTools(crawl.pages);
  return {
    version: 'v0.3',
    url: crawl.url,
    runId: crawl.runId,
    crawledAt: crawl.crawledAt,
    pages: crawl.pages.map((p) => ({ url: p.url, title: p.title, depth: p.depth })),
    tools,
    workflows: [],
    decisions: [],
    briefing: `## Site Purpose\n_${reason}._\n\n## Key Workflows\n_None synthesized._\n\n## Tool Catalog\n${tools
      .map((t) => `- \`${t.name}\` — ${t.description}`)
      .join('\n') || '_(empty)_'}\n\n## Decision Tree\n_None synthesized._\n\n## Limitations\n${reason}.\n\n## Trust\nManifest unsigned. Run \`npx web3-webmcp sign <domain>\` if self-hosting.\n`,
    stats: { pagesCount: crawl.pages.length, toolsCount: tools.length, workflowsCount: 0, llmTokensUsed: 0 },
  };
}

export async function synthesize(crawl: CrawlResult, opts: SynthesizeOpts = {}): Promise<SiteGraph> {
  const tools = dedupTools(crawl.pages);
  const llm = opts.llmProvider === undefined ? getLlmProvider() : opts.llmProvider;
  if (!llm) return fallbackSiteGraph(crawl);

  const validNames = { tools: new Set(tools.map((t) => t.name)), workflows: new Set<string>() };
  const userMsg = buildPrompt(crawl, tools);
  let raw = await llm.complete({ system: SYNTHESIS_SYSTEM_PROMPT, user: userMsg, maxTokens: 4096, temperature: 0.2 });
  let parsed = tryParseSynthesis(raw, validNames);
  if (!parsed) {
    raw = await llm.complete({
      system: SYNTHESIS_SYSTEM_PROMPT + '\n\nReturn ONLY the JSON object. Start with { and end with }. No prose, no fences.',
      user: userMsg,
      maxTokens: 4096,
      temperature: 0,
    });
    parsed = tryParseSynthesis(raw, validNames);
  }
  if (!parsed) return fallbackSiteGraph(crawl, 'LLM returned invalid JSON after retry');

  const cap = opts.maxBriefingChars ?? MAX_BRIEFING_CHARS_DEFAULT;
  const briefing = parsed.briefing.length > cap ? parsed.briefing.slice(0, cap) + '\n\n_[truncated to fit briefing budget]_' : parsed.briefing;

  return {
    version: 'v0.3',
    url: crawl.url,
    runId: crawl.runId,
    crawledAt: crawl.crawledAt,
    pages: crawl.pages.map((p) => ({ url: p.url, title: p.title, depth: p.depth })),
    tools,
    workflows: parsed.workflows,
    decisions: parsed.decisions,
    briefing,
    stats: {
      pagesCount: crawl.pages.length,
      toolsCount: tools.length,
      workflowsCount: parsed.workflows.length,
      llmTokensUsed: estimateTokens(userMsg) + estimateTokens(raw),
    },
  };
}

// Used by tests + emitter type-guard; placed here so all SiteGraph code lives in one file.
export function isSiteGraph(x: unknown): x is SiteGraph {
  return !!x && typeof x === 'object' && (x as { version?: unknown }).version === 'v0.3' && Array.isArray((x as { workflows?: unknown }).workflows) && Array.isArray((x as { decisions?: unknown }).decisions);
}

// Re-export for emitter consumers without forcing them through scanner/index.
export type { JSONSchema };
