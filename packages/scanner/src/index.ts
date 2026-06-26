/**
 * Static-fetch + signature-match scanner.
 * Fetches HTML → extracts <script src> URLs → downloads up to 5 bundles (5MB total)
 * → runs all detectors against the concatenated text → returns DetectionResult.
 *
 * v0.2: also runs the LLM analyze step (when LLM_PROVIDER set) and merges generic tools
 * into the result so the same scan covers web3 dApps + generic sites in one pass.
 *
 * NO Playwright. NO heavy AST library. p95 < 1s on typical dApp.
 */

import { request } from 'undici';
import type { DetectionResult, GenericToolPrimitive } from '@webmcp/shared';
import { CHAIN_HINTS, DETECTORS, WALLET_ADAPTERS, type DetectorRule } from './detectors.js';
import { analyze, synthesizeWithoutLlm } from './analyze.js';
import { emptyDomFeatures, parseHtml, type DomFeatures } from './dom-parser.js';
import { detectWebMCP, type WebMCPCall } from './webmcp-detector.js';
import { discoverApi } from './api-discovery.js';

export { crawl } from './crawler.js';
export type { CrawlOpts, CrawlResult, CrawlStats, PageScan } from './crawler.js';
export { synthesize, dedupTools, fallbackSiteGraph, isSiteGraph } from './synthesize.js';
export type { SiteGraph, SynthesizeOpts, ToolEntry, Workflow, DecisionBranch } from './synthesize.js';
// v0.2.5 — re-exports so external consumers can import via @webmcp/scanner.
export { parseHtml, emptyDomFeatures } from './dom-parser.js';
export type { DomFeatures, FormField, FormSummary, ButtonSummary, LinkSummary, TableSummary } from './dom-parser.js';
export { detectWebMCP } from './webmcp-detector.js';
export type { WebMCPCall, WebMCPSource } from './webmcp-detector.js';
export { synthesizeWithoutLlm } from './analyze.js';
// v0.2.6 — L4 API discovery layer.
export { discoverApi, openapiToTools } from './api-discovery.js';
export type { ApiDiscovery } from './api-discovery.js';

const MAX_BUNDLES = 5;
const MAX_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8000;

async function fetchText(url: string, maxBytes = MAX_BYTES): Promise<string> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await request(url, {
      signal: ac.signal,
      headers: { 'user-agent': 'Mozilla/5.0 web3-webmcp-scanner/0.1' },
      maxRedirections: 5,
    });
    if (res.statusCode >= 400) return '';
    let total = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of res.body) {
      total += (chunk as Buffer).length;
      if (total > maxBytes) break;
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function extractScriptUrls(html: string, base: string): string[] {
  const urls: string[] = [];
  const re = /<script\b[^>]*\bsrc=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    try {
      urls.push(new URL(m[1]!, base).toString());
    } catch {
      /* ignore */
    }
  }
  return urls.slice(0, MAX_BUNDLES);
}

function matchesAddresses(text: string, addrs: string[]): string[] {
  const lower = text.toLowerCase();
  return addrs.filter((a) => lower.includes(a));
}

function matchesPatterns(text: string, patterns: string[]): string[] {
  const hits: string[] = [];
  for (const p of patterns) {
    try {
      if (new RegExp(p, 'i').test(text)) hits.push(p);
    } catch {
      /* invalid regex in config — ignore */
    }
  }
  return hits;
}

function runDetector(d: DetectorRule, text: string): { detected: boolean; confidence: number; evidence: string[] } {
  const ev: string[] = [];
  let signal = 0;
  let hasStrongSignal = false;
  if (d.anyOf?.addressesLower?.length) {
    const hits = matchesAddresses(text, d.anyOf.addressesLower);
    if (hits.length) {
      signal += 1;
      hasStrongSignal = true; // contract addresses are site-specific high-confidence
      ev.push(...hits.map((h) => `addr:${h}`));
    }
  }
  if (d.anyOf?.patterns?.length) {
    const hits = matchesPatterns(text, d.anyOf.patterns);
    if (hits.length) {
      // Patterns alone are NOISY (brand strings embedded in ecosystem libs, English-word
      // collisions like "Across", etc.). They confirm site-specific behavior only when
      // paired with an address or import hit.
      signal += 0.4;
      ev.push(...hits.slice(0, 3).map((h) => `pat:${h}`));
    }
  }
  if (d.anyOf?.imports?.length) {
    const hits = d.anyOf.imports.filter((i) => text.includes(`'${i}'`) || text.includes(`"${i}"`));
    if (hits.length) {
      signal += 0.5;
      hasStrongSignal = true; // explicit npm import string is a strong site-specific signal
      ev.push(...hits.map((h) => `imp:${h}`));
    }
  }
  const weight = d.weight ?? 1;
  const confidence = Math.min(1, signal * weight);
  // Require a strong signal (address OR import) to mark detected. Pattern-only hits
  // surface as low-confidence candidates so the UI can show them but not auto-enable.
  return { detected: hasStrongSignal && confidence >= 0.5, confidence, evidence: ev };
}

function detectAdapter(text: string): DetectionResult['walletAdapter'] {
  for (const a of WALLET_ADAPTERS) {
    if (a.patterns.some((p) => new RegExp(p, 'i').test(text))) {
      return a.name as NonNullable<DetectionResult['walletAdapter']>;
    }
  }
  return 'unknown';
}

function detectChains(text: string): number[] {
  const found: Set<number> = new Set();
  for (const [cid, hints] of Object.entries(CHAIN_HINTS)) {
    for (const h of hints) {
      try {
        if (new RegExp(h, 'i').test(text)) {
          found.add(Number(cid));
          break;
        }
      } catch {
        /* invalid regex in config — ignore */
      }
    }
  }
  return [...found].sort((a, b) => a - b);
}

export async function scan(
  url: string,
): Promise<DetectionResult & { genericTools: GenericToolPrimitive[]; domFeatures: DomFeatures; webMCPCalls: WebMCPCall[] }> {
  const start = Date.now();
  const html = await fetchText(url);
  if (!html) {
    return {
      url,
      scannedAt: new Date().toISOString(),
      primitives: DETECTORS.map((d) => ({ name: d.name, detected: false, confidence: 0, evidence: [] })),
      walletAdapter: 'unknown',
      chains: [],
      durationMs: Date.now() - start,
      genericTools: [],
      domFeatures: emptyDomFeatures(),
      webMCPCalls: [],
    };
  }
  const scriptUrls = extractScriptUrls(html, url);
  // v0.2.6 — fan out: bundle fetch + L4 API discovery (openapi/sitemap) in parallel.
  // Discovery is cheap (2 small HEAD-ish GETs) and zero-cost for sites that don't expose it.
  const [bundles, discovered] = await Promise.all([
    Promise.all(scriptUrls.map((u) => fetchText(u))),
    discoverApi(url, fetchText),
  ]);
  const corpus = [html, ...bundles].join('\n\n');

  // v0.2.5 — pre-extract per-page features used by analyze() AND surfaced in
  // the scan() result for downstream consumers (v0.3 crawler + emitter).
  const domFeatures = parseHtml(html, url);
  const webMCPCalls = detectWebMCP(corpus, html);

  // Run web3 detectors and LLM analyze in parallel. The LLM path falls back
  // to the deterministic synthesizer in two cases (treated identically per
  // v0.2.5 anchor 4 "no site is ever empty"):
  //   (a) the LLM throws (timeout / 5xx / auth) — `.catch()` below
  //   (b) the LLM succeeds but returns 0 valid tools (provenance dropped them
  //       all, or the corpus had nothing the model could ground) — handled
  //       after the await by checking `llmTools.length`.
  const bundleSamples = bundles.filter((b) => b.length > 0);
  const [primitives, walletAdapter, chains, llmRaw] = await Promise.all([
    Promise.resolve(DETECTORS.map((d) => ({ name: d.name, ...runDetector(d, corpus) }))),
    Promise.resolve(detectAdapter(corpus)),
    Promise.resolve(detectChains(corpus)),
    analyze({ url, html, scriptBundleSamples: bundleSamples, domFeatures, webMCPCalls }).catch(() => [] as GenericToolPrimitive[]),
  ]);
  const llmTools = llmRaw.length > 0 ? llmRaw : synthesizeWithoutLlm(domFeatures, webMCPCalls);

  // v0.2.6 — merge L4 (deterministic openapi) with L3 (LLM) tools. Openapi wins
  // on name conflict because its schema + call template is the ground truth.
  const genericTools = mergeGenericTools(discovered.tools, llmTools);

  return {
    url,
    scannedAt: new Date().toISOString(),
    primitives,
    walletAdapter,
    chains,
    durationMs: Date.now() - start,
    genericTools,
    domFeatures,
    webMCPCalls,
  };
}


/**
 * Merge deterministic + LLM tool sets — openapi wins on name conflict.
 * Single source of truth for the merge policy; used by `scan()` only.
 */
function mergeGenericTools(deterministic: GenericToolPrimitive[], llm: GenericToolPrimitive[]): GenericToolPrimitive[] {
  const seen = new Set(deterministic.map((t) => t.name));
  return [...deterministic, ...llm.filter((t) => !seen.has(t.name))];
}
