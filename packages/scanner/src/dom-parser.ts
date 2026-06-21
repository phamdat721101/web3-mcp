/**
 * DOM parser — v0.2.5 PRD-L1.
 *
 * Pure function: same html + same baseUrl → same DomFeatures (no I/O, no LLM).
 * Replaces analyze.ts's regex-only `extract`/`extractLinks` with a real DOM walker.
 *
 * SOLID:
 *   - SRP: extraction only. Bundle regex is L2. Tool translation is L3.
 *   - DIP: takes html + baseUrl as primitives; tests pass mock HTML strings.
 *   - OCP: a new shape (microformats v2, etc.) is appending one block, not editing.
 *
 * Failure mode: malformed HTML never throws — returns empty skeleton.
 * Length: deliberately keeps types + body in one file (~220 LOC). Splitting
 * types into a sibling re-export file would violate AGENTS.md "essential files only".
 */

import { parseHTML } from 'linkedom';

export interface FormField { name: string; type: string; required: boolean; placeholder?: string }
export interface FormSummary { id?: string; action?: string; method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; fields: FormField[]; ariaLabel?: string }
export interface ButtonSummary { text: string; ariaLabel?: string; dataAction?: string; onClick?: boolean }
export interface LinkSummary { href: string; text: string; rel?: string; ariaLabel?: string; isInternal: boolean }
export interface TableSummary { caption?: string; columns: string[]; rowCount: number }

export interface DomFeatures {
  title: string;
  description?: string;
  ogType?: string;
  semanticElements: { nav: number; header: number; main: number; article: number; section: number; aside: number; footer: number };
  forms: FormSummary[];
  buttons: ButtonSummary[];
  inputsOutsideForm: { name: string; type: string; placeholder?: string }[];
  links: LinkSummary[];
  ariaLandmarks: { role: string; ariaLabel?: string; ariaLabelledby?: string }[];
  tables: TableSummary[];
  dialogs: number;
  details: number;
  jsonLd: object[];
  microdata: object[];
}

export function emptyDomFeatures(): DomFeatures {
  return {
    title: '',
    semanticElements: { nav: 0, header: 0, main: 0, article: 0, section: 0, aside: 0, footer: 0 },
    forms: [], buttons: [], inputsOutsideForm: [], links: [], ariaLandmarks: [], tables: [],
    dialogs: 0, details: 0, jsonLd: [], microdata: [],
  };
}

// Iteration bounds — keeps p95 latency predictable on adversarial HTML.
const MAX = { forms: 20, buttons: 30, links: 50, tables: 10, landmarks: 30, inputs: 20, jsonLd: 10, microdata: 20 };
const MAX_TEXT = 100;

/** Parse `html` (resolved against `baseUrl`) into a structured DomFeatures. Pure, deterministic, never throws. */
export function parseHtml(html: string, baseUrl: string): DomFeatures {
  let document: Document;
  try { ({ document } = parseHTML(html)); } catch { return emptyDomFeatures(); }

  const out = emptyDomFeatures();
  const baseHost = safeHostname(baseUrl);

  // Site identity
  out.title = (document.querySelector('title')?.textContent ?? '').trim();
  const desc =
    document.querySelector('meta[name="description"]')?.getAttribute('content') ??
    document.querySelector('meta[property="og:description"]')?.getAttribute('content');
  if (desc) out.description = desc;
  const ogType = document.querySelector('meta[property="og:type"]')?.getAttribute('content');
  if (ogType) out.ogType = ogType;

  // Semantic HTML5
  for (const tag of ['nav', 'header', 'main', 'article', 'section', 'aside', 'footer'] as const) {
    out.semanticElements[tag] = document.querySelectorAll(tag).length;
  }

  // Forms
  for (const form of [...document.querySelectorAll('form')].slice(0, MAX.forms)) {
    const fields: FormField[] = [];
    for (const f of form.querySelectorAll('input, select, textarea')) {
      const name = f.getAttribute('name') ?? '';
      if (!name) continue;
      const tag = f.tagName.toLowerCase();
      const placeholder = f.getAttribute('placeholder') ?? undefined;
      fields.push({
        name,
        type: tag === 'input' ? f.getAttribute('type') ?? 'text' : tag,
        required: f.hasAttribute('required'),
        ...(placeholder !== undefined ? { placeholder } : {}),
      });
    }
    const action = resolveUrl(form.getAttribute('action'), baseUrl);
    const method = (form.getAttribute('method') ?? 'GET').toUpperCase();
    const id = form.getAttribute('id') ?? undefined;
    const ariaLabel = form.getAttribute('aria-label') ?? undefined;
    out.forms.push({
      ...(id ? { id } : {}),
      ...(action ? { action } : {}),
      method: (method === 'POST' || method === 'PUT' || method === 'DELETE' ? method : 'GET') as FormSummary['method'],
      fields,
      ...(ariaLabel ? { ariaLabel } : {}),
    });
  }

  // Buttons
  for (const btn of [...document.querySelectorAll('button, [role="button"]')].slice(0, MAX.buttons)) {
    const text = squash((btn.textContent ?? '').trim()).slice(0, 80);
    const ariaLabel = btn.getAttribute('aria-label') ?? undefined;
    const dataAction = btn.getAttribute('data-action') ?? undefined;
    if (!text && !ariaLabel) continue;
    out.buttons.push({
      text,
      ...(ariaLabel ? { ariaLabel } : {}),
      ...(dataAction ? { dataAction } : {}),
      ...(btn.hasAttribute('onclick') ? { onClick: true } : {}),
    });
  }

  // Inputs outside any form (modern controlled-component React)
  for (const input of document.querySelectorAll('input, select, textarea')) {
    if (out.inputsOutsideForm.length >= MAX.inputs) break;
    if (input.closest('form')) continue;
    const name = input.getAttribute('name') ?? input.getAttribute('id') ?? '';
    if (!name) continue;
    const tag = input.tagName.toLowerCase();
    const placeholder = input.getAttribute('placeholder') ?? undefined;
    out.inputsOutsideForm.push({
      name,
      type: tag === 'input' ? input.getAttribute('type') ?? 'text' : tag,
      ...(placeholder !== undefined ? { placeholder } : {}),
    });
  }

  // Links
  for (const a of [...document.querySelectorAll('a[href]')].slice(0, MAX.links)) {
    const raw = a.getAttribute('href') ?? '';
    if (!raw || /^(?:#|mailto:|javascript:|tel:)/.test(raw)) continue;
    const resolved = resolveUrl(raw, baseUrl) ?? raw;
    const linkHost = safeHostname(resolved);
    const rel = a.getAttribute('rel') ?? undefined;
    const ariaLabel = a.getAttribute('aria-label') ?? undefined;
    out.links.push({
      href: resolved,
      text: squash((a.textContent ?? '').trim()).slice(0, MAX_TEXT),
      ...(rel ? { rel } : {}),
      ...(ariaLabel ? { ariaLabel } : {}),
      isInternal: !!linkHost && !!baseHost && linkHost === baseHost,
    });
  }

  // ARIA landmarks
  for (const el of [...document.querySelectorAll('[role]')].slice(0, MAX.landmarks)) {
    const role = el.getAttribute('role') ?? '';
    if (!role) continue;
    const ariaLabel = el.getAttribute('aria-label') ?? undefined;
    const ariaLabelledby = el.getAttribute('aria-labelledby') ?? undefined;
    out.ariaLandmarks.push({ role, ...(ariaLabel ? { ariaLabel } : {}), ...(ariaLabelledby ? { ariaLabelledby } : {}) });
  }

  // Tables
  for (const tbl of [...document.querySelectorAll('table')].slice(0, MAX.tables)) {
    const caption = tbl.querySelector('caption')?.textContent?.trim() || undefined;
    const columns = [...tbl.querySelectorAll('thead th')].map((th) => squash((th.textContent ?? '').trim())).filter(Boolean);
    const rowCount = tbl.querySelectorAll('tbody tr').length || tbl.querySelectorAll('tr').length;
    out.tables.push({ ...(caption ? { caption } : {}), columns, rowCount });
  }

  // Disclosure
  out.dialogs = document.querySelectorAll('dialog').length;
  out.details = document.querySelectorAll('details').length;

  // JSON-LD
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    if (out.jsonLd.length >= MAX.jsonLd) break;
    try {
      const parsed = JSON.parse(script.textContent ?? '');
      if (parsed && typeof parsed === 'object') out.jsonLd.push(parsed);
    } catch { /* skip malformed */ }
  }

  // Microdata
  for (const item of document.querySelectorAll('[itemscope]')) {
    if (out.microdata.length >= MAX.microdata) break;
    const itemtype = item.getAttribute('itemtype');
    const props: Record<string, string> = {};
    for (const p of item.querySelectorAll('[itemprop]')) {
      const name = p.getAttribute('itemprop') ?? '';
      if (!name) continue;
      const v = (p.getAttribute('content') ?? p.textContent ?? '').trim().slice(0, 200);
      if (v) props[name] = v;
    }
    if (Object.keys(props).length > 0) out.microdata.push({ '@type': itemtype, ...props });
  }

  return out;
}

// File-local helpers — per AGENTS.md "utilities go in the file that uses them".
function squash(s: string): string { return s.replace(/\s+/g, ' '); }
function resolveUrl(maybeRel: string | null | undefined, base: string): string | undefined {
  if (!maybeRel) return undefined;
  try { return new URL(maybeRel, base).toString(); } catch { return undefined; }
}
function safeHostname(url: string): string | undefined {
  try { return new URL(url).hostname || undefined; } catch { return undefined; }
}
