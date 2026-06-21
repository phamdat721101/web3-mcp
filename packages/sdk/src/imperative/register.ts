/**
 * Imperative API: registerWeb3Tool(primitive) + initWeb3WebMCP({ adapter }).
 *
 * Single source of truth for the in-memory registry. Both the declarative parser
 * and the user's imperative calls land here. The MCP-server emitter (Task 9)
 * reads from this registry too.
 */

import type { Primitive, PrimitiveContext, WalletAdapter } from '@webmcp/shared';
import { ensurePolyfilled } from '../polyfill/shim.js';

export interface InitOptions {
  /** Wallet adapter used for browser-only primitives. Required for browser usage. */
  adapter?: WalletAdapter;
  /** Skip the @mcp-b/global polyfill load even if `navigator.webMCP` is missing (test only). */
  skipPolyfill?: boolean;
}

interface NavigatorWithWebMCP {
  webMCP?: { registerTool: (tool: unknown) => void };
}

const registry = new Map<string, Primitive>();
let currentAdapter: WalletAdapter | undefined;
let initialized = false;

/** Idempotent. Browser-only side effects: loads polyfill if needed. */
export async function initWeb3WebMCP(opts: InitOptions = {}): Promise<void> {
  if (initialized) {
    if (opts.adapter) currentAdapter = opts.adapter;
    return;
  }
  initialized = true;
  currentAdapter = opts.adapter;
  if (typeof window !== 'undefined' && !opts.skipPolyfill) {
    await ensurePolyfilled();
  }
}

/** Register a Primitive with both our registry and the WebMCP host (browser only). */
export function registerWeb3Tool(p: Primitive): void {
  registry.set(p.name, p);
  if (typeof navigator === 'undefined') return; // server runtime — registry only
  const nav = navigator as NavigatorWithWebMCP;
  if (!nav.webMCP) return; // polyfill failed or not loaded — registry-only fallback

  nav.webMCP.registerTool({
    name: p.name,
    description: p.description,
    inputSchema: p.inputSchema,
    execute: async (args: unknown) => {
      const ctx: PrimitiveContext = { adapter: currentAdapter, runtime: 'browser' };
      return p.invoke(args as Parameters<Primitive['invoke']>[0], ctx);
    },
  });
}

export function getRegisteredPrimitives(): Primitive[] {
  return Array.from(registry.values());
}

/** Test-only reset. Do not call in production. */
export function resetRegistryForTests(): void {
  registry.clear();
  currentAdapter = undefined;
  initialized = false;
}

/** Internal: lets primitives access the configured adapter without a global. */
export function _getAdapter(): WalletAdapter | undefined {
  return currentAdapter;
}
