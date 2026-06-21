/**
 * THE single base for all 15 primitives. Do not duplicate this logic per primitive.
 * Use `definePrimitive(spec)` everywhere. The helper handles:
 *   - schema validation (AJV with formats)
 *   - error wrapping (WebMCPError with VALIDATION_FAILED on bad input)
 *   - browser-only enforcement (BROWSER_ONLY when serverCompatible=false in server ctx)
 *   - telemetry hook (optional onCall callback)
 * If you find yourself writing try/catch + validate + execute, you're copy-pasting. Stop and edit this file.
 */

import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { WebMCPError } from './errors.js';
import type { JSONSchema } from './types.js';
import type { WalletAdapter } from './wallet-adapter.js';

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
// custom format for ethereum address (cheap; lowercase hex 40 chars)
ajv.addFormat('address', /^0x[0-9a-fA-F]{40}$/);
ajv.addFormat('hex', /^0x[0-9a-fA-F]*$/);
ajv.addFormat('decimal', /^[0-9]+(\.[0-9]+)?$/);

export interface PrimitiveContext {
  /** Browser-only primitives require this. Server emitter passes undefined. */
  adapter?: WalletAdapter;
  /** Tells the primitive whether it's running in the browser or in an emitted MCP server. */
  runtime: 'browser' | 'server';
  /** Free-form per-call metadata (e.g. user-id from JWT, request-id). */
  meta?: Record<string, unknown>;
}

export interface PrimitiveSpec<TIn, TOut> {
  name: string; // e.g. 'wallet.connect'
  description: string;
  inputSchema: JSONSchema;
  outputSchema?: JSONSchema;
  serverCompatible: boolean;
  execute: (args: TIn, ctx: PrimitiveContext) => Promise<TOut>;
  /** Optional: called after each execute (success or failure). Use for telemetry only. */
  onCall?: (info: { ok: boolean; durationMs: number; error?: WebMCPError }) => void;
}

export interface Primitive<TIn = unknown, TOut = unknown> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JSONSchema;
  readonly outputSchema?: JSONSchema;
  readonly serverCompatible: boolean;
  invoke(args: TIn, ctx: PrimitiveContext): Promise<TOut>;
}

export function definePrimitive<TIn = unknown, TOut = unknown>(
  spec: PrimitiveSpec<TIn, TOut>,
): Primitive<TIn, TOut> {
  const validate = ajv.compile<TIn>(spec.inputSchema as object) as ValidateFunction<TIn>;

  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    outputSchema: spec.outputSchema,
    serverCompatible: spec.serverCompatible,
    async invoke(args: TIn, ctx: PrimitiveContext): Promise<TOut> {
      const start = Date.now();
      try {
        if (ctx.runtime === 'server' && !spec.serverCompatible) {
          throw new WebMCPError(
            'BROWSER_ONLY',
            `${spec.name} requires a browser wallet context and cannot run server-side`,
          );
        }
        if (!validate(args)) {
          throw new WebMCPError('VALIDATION_FAILED', `Input invalid for ${spec.name}`, {
            errors: validate.errors,
          });
        }
        if (!spec.serverCompatible && !ctx.adapter) {
          throw new WebMCPError('ADAPTER_NOT_CONFIGURED', `${spec.name} needs a WalletAdapter`);
        }
        const out = await spec.execute(args, ctx);
        spec.onCall?.({ ok: true, durationMs: Date.now() - start });
        return out;
      } catch (e) {
        const err =
          e instanceof WebMCPError
            ? e
            : new WebMCPError('UPSTREAM_FAILED', e instanceof Error ? e.message : String(e));
        spec.onCall?.({ ok: false, durationMs: Date.now() - start, error: err });
        throw err;
      }
    },
  };
}
