/**
 * Primitives 7-8: payment.send (browser-only) + payment.x402 (server-OK via n-payment).
 *
 * payment.x402 is the only payment primitive that runs server-side too:
 * server-side x402 uses an EIP-712-signed authorization (no live wallet popup).
 * If `@phamnim/n-payment` is not installed, the primitive throws UPSTREAM_FAILED.
 */

import { definePrimitive, requireAdapter, WebMCPError } from '@webmcp/shared';

export const paymentSend = definePrimitive<
  { to: string; asset: string; amount: string; chainId?: number },
  { hash: string }
>({
  name: 'payment.send',
  description: 'Send a token (USDC, USDT, RLUSD…) or native asset to an address',
  inputSchema: {
    type: 'object',
    properties: {
      to: { type: 'string', format: 'address' },
      asset: { type: 'string', enum: ['ETH', 'USDC', 'USDT', 'DAI', 'RLUSD'] },
      amount: { type: 'string', format: 'decimal' },
      chainId: { type: 'integer', minimum: 1 },
    },
    required: ['to', 'asset', 'amount'],
    additionalProperties: false,
  },
  serverCompatible: false,
  execute: async (args, ctx) => {
    const adapter = requireAdapter(ctx.adapter);
    // For v0.1 we route everything through sendTransaction. Real ERC-20 calldata
    // construction lives in the per-chain helpers — kept thin to avoid bloating SDK.
    if (args.asset === 'ETH') {
      return adapter.sendTransaction({ to: args.to, value: args.amount, ...(args.chainId ? { chainId: args.chainId } : {}) });
    }
    // ERC-20 transfer: 0xa9059cbb <pad to>+<pad value> — left to chain-specific helpers.
    // For minimal-essential code, primitive emits a structured error pointing to v0.2 path.
    throw new WebMCPError(
      'UPSTREAM_FAILED',
      `Token ${args.asset} requires a chain-specific encoder; install the matching helper or call tx.send with calldata.`,
    );
  },
});

interface NPayClient {
  payForService(opts: { url: string; method?: string; body?: unknown; maxAmount?: string }): Promise<{
    status: number;
    body: unknown;
    paid?: { txHash: string; amount: string };
  }>;
}

let cachedClient: NPayClient | null | undefined;
async function loadNPayment(): Promise<NPayClient | null> {
  if (cachedClient !== undefined) return cachedClient;
  try {
    // @ts-expect-error optional dep
    const mod = await import('@phamnim/n-payment');
    cachedClient = (mod.default ?? mod) as NPayClient;
  } catch {
    cachedClient = null;
  }
  return cachedClient;
}

export const paymentX402 = definePrimitive<
  { url: string; method?: 'GET' | 'POST'; body?: Record<string, unknown>; maxAmount?: string },
  { status: number; body: unknown; paid?: { txHash: string; amount: string } }
>({
  name: 'payment.x402',
  description: 'Call an x402 paid endpoint with auto-payment via @phamnim/n-payment',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', format: 'uri' },
      method: { type: 'string', enum: ['GET', 'POST'] },
      body: { type: 'object' },
      maxAmount: { type: 'string', format: 'decimal' },
    },
    required: ['url'],
  },
  serverCompatible: true,
  execute: async (args) => {
    const client = await loadNPayment();
    if (!client) {
      throw new WebMCPError(
        'UPSTREAM_FAILED',
        '@phamnim/n-payment not installed; run `npm install @phamnim/n-payment` to enable payment.x402',
      );
    }
    return client.payForService(args);
  },
});
