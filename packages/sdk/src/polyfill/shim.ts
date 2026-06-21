/**
 * Lazy-load `@mcp-b/global` polyfill ONLY when Chrome 146 native API is absent.
 * Must not throw — silent degradation: if polyfill missing, registry-only mode.
 */

interface NavigatorWithWebMCP {
  webMCP?: unknown;
}

let attempted = false;

export async function ensurePolyfilled(): Promise<boolean> {
  if (attempted) return Boolean((navigator as NavigatorWithWebMCP).webMCP);
  attempted = true;

  if (typeof navigator === 'undefined') return false;
  if ((navigator as NavigatorWithWebMCP).webMCP) return true; // native Chrome 146+

  try {
    // dynamic import — only paid if user opts into the polyfill peer-dep
    // @ts-expect-error optional peer dep, may not be installed
    await import('@mcp-b/global');
    return Boolean((navigator as NavigatorWithWebMCP).webMCP);
  } catch {
    // eslint-disable-next-line no-console
    console.warn(
      '[web3-webmcp] navigator.webMCP not available and @mcp-b/global polyfill not installed. ' +
        'Falling back to registry-only mode (tools registered but not exposed to host agent).',
    );
    return false;
  }
}
