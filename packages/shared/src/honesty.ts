/**
 * Honesty envelope — single helper applied at the MCP boundary.
 * Per the WebMCP honest-web spec (Jun 17 F2): every tool response carries
 * { status, confidence, error_proof? } so agents can distinguish ok / partial /
 * error without parsing tool-specific shapes.
 *
 * Applied at TWO places (and ONLY two — no copy-paste):
 *   - packages/sdk/src/emitter/index.ts  (emitted MCP server's tools/call handler)
 *   - packages/mcp-host/src/index.ts     (hosted MCP-host tools/call handler)
 */

import { isWebMCPError } from './errors.js';

export type HonestStatus = 'ok' | 'error' | 'partial';

export interface HonestEnvelope<T = unknown> {
  status: HonestStatus;
  confidence: number; // 0..1
  value?: T;
  error_proof?: { code: string; detail: string; details?: Record<string, unknown> };
}

export interface WrapHonestOpts {
  /** Confidence to assign on success. Defaults to 1 for SDK primitives.
   *  LLM-extracted tools can pass < 1 (e.g. 0.7) to signal lower trust. */
  confidence?: number;
}

/**
 * Run a producer; map exceptions to error envelope. Pure. Does NOT swallow logging
 * — caller observes by reading envelope.status, never via try/catch.
 */
export async function wrapHonest<T>(
  produce: () => Promise<T>,
  opts: WrapHonestOpts = {},
): Promise<HonestEnvelope<T>> {
  try {
    const value = await produce();
    return { status: 'ok', confidence: opts.confidence ?? 1, value };
  } catch (e) {
    if (isWebMCPError(e)) {
      return {
        status: 'error',
        confidence: 0,
        error_proof: { code: e.code, detail: e.message, ...(e.details ? { details: e.details } : {}) },
      };
    }
    return {
      status: 'error',
      confidence: 0,
      error_proof: { code: 'INTERNAL', detail: e instanceof Error ? e.message : String(e) },
    };
  }
}
