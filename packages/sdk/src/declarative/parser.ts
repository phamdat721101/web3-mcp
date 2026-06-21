/**
 * Declarative API: parse `<form data-tool-name="...">` → JSON Schema → registerWeb3Tool.
 *
 * Per Tara's WebMCP spec:
 *  - <form data-tool-name="...">  triggers tool registration
 *  - data-tool-description="..."  optional
 *  - <input name=".."> children   become schema properties
 *  - data-tool-format="..."       maps to JSON Schema `format`
 *
 * Browser-only DOM helper. Pure function: pass in a Document (or document by default).
 * Watches MutationObserver for dynamically-added forms.
 */

import { definePrimitive, type JSONSchema, type Primitive } from '@webmcp/shared';
import { registerWeb3Tool } from '../imperative/register.js';

type InputEl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const TYPE_MAP: Record<string, JSONSchema['type']> = {
  number: 'number',
  range: 'number',
  checkbox: 'boolean',
  // everything else (text, email, url, password, hidden, …) → string
};

function fieldSchema(el: InputEl): JSONSchema {
  const baseType =
    el.tagName === 'SELECT'
      ? 'string'
      : el.tagName === 'TEXTAREA'
        ? 'string'
        : (TYPE_MAP[(el as HTMLInputElement).type] ?? 'string');
  const schema: JSONSchema = { type: baseType };
  const fmt = el.getAttribute('data-tool-format');
  if (fmt) schema.format = fmt;
  if (el.tagName === 'SELECT') {
    const options = Array.from((el as HTMLSelectElement).options).map((o) => o.value);
    if (options.length) schema.enum = options;
  }
  if ((el as HTMLInputElement).pattern) schema.pattern = (el as HTMLInputElement).pattern;
  if ((el as HTMLInputElement).min) schema.minimum = Number((el as HTMLInputElement).min);
  if ((el as HTMLInputElement).max) schema.maximum = Number((el as HTMLInputElement).max);
  return schema;
}

function buildPrimitiveFromForm(form: HTMLFormElement): Primitive | null {
  const name = form.getAttribute('data-tool-name');
  if (!name) return null;
  const description = form.getAttribute('data-tool-description') ?? `Submit form ${name}`;

  const fields = Array.from(form.querySelectorAll<InputEl>('input[name], select[name], textarea[name]'));
  const properties: Record<string, JSONSchema> = {};
  const required: string[] = [];
  for (const f of fields) {
    if (!f.name || f.type === 'submit' || f.type === 'button') continue;
    properties[f.name] = fieldSchema(f);
    if (f.required) required.push(f.name);
  }

  return definePrimitive({
    name,
    description,
    inputSchema: {
      type: 'object',
      properties,
      ...(required.length ? { required } : {}),
      additionalProperties: false,
    },
    serverCompatible: false, // declarative forms are inherently page-coupled
    execute: async (args) => {
      // Fill the form and dispatch submit so the existing page handler runs.
      // Set `agent-invoked` boolean attribute so the page can distinguish.
      form.setAttribute('agent-invoked', 'true');
      for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
        const el = form.elements.namedItem(k) as InputEl | null;
        if (el) el.value = String(v);
      }
      // Dispatch submit; consumer's existing onsubmit handler runs.
      const ok = form.requestSubmit ? form.requestSubmit() : form.submit();
      void ok;
      // Resolve immediately — page submit semantics are async / navigation-dependent.
      // For SPA forms, page can override `execute` via imperative API instead.
      return { submitted: true };
    },
  });
}

export interface ParseOpts {
  doc?: Document;
  /** When true, MutationObserver tracks dynamically-added forms. Default: true in browser. */
  watch?: boolean;
}

export function parseDeclarativeForms(opts: ParseOpts = {}): Primitive[] {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!doc) return [];
  const found: Primitive[] = [];

  const scan = (root: ParentNode) => {
    const forms = root.querySelectorAll<HTMLFormElement>('form[data-tool-name]');
    forms.forEach((f) => {
      const p = buildPrimitiveFromForm(f);
      if (!p) return;
      registerWeb3Tool(p);
      found.push(p);
    });
  };

  scan(doc);

  if (opts.watch !== false && typeof MutationObserver !== 'undefined') {
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        m.addedNodes.forEach((n) => {
          if (n.nodeType === 1) scan(n as Element);
        });
      }
    });
    obs.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true });
  }

  return found;
}
