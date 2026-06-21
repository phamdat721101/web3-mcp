/**
 * Primitives 9-10: swap.execute, lend.deposit, lend.borrow, lend.repay.
 *
 * All browser-only. Protocol routers (Uniswap V3, Aave V3, etc.) are passed as DATA
 * (router address + ABI selector) — keeps SDK code generic. Per-protocol calldata
 * encoding lives in the consumer dApp; SDK only orchestrates the WalletAdapter call.
 */

import { definePrimitive, requireAdapter } from '@webmcp/shared';

export const swapExecute = definePrimitive<
  {
    router: string; // 0xE592… (Uniswap V3) or any V3-style router
    tokenIn: string;
    tokenOut: string;
    amountIn: string;
    minAmountOut: string;
    recipient?: string;
    deadlineSeconds?: number;
    /** Pre-encoded calldata for the swap. dApp builds this; SDK only forwards. */
    calldata: string;
    chainId?: number;
  },
  { hash: string }
>({
  name: 'swap.execute',
  description: 'Execute a token swap via a V3-style router (Uniswap, Velodrome, Aerodrome…)',
  inputSchema: {
    type: 'object',
    properties: {
      router: { type: 'string', format: 'address' },
      tokenIn: { type: 'string', format: 'address' },
      tokenOut: { type: 'string', format: 'address' },
      amountIn: { type: 'string', format: 'decimal' },
      minAmountOut: { type: 'string', format: 'decimal' },
      recipient: { type: 'string', format: 'address' },
      deadlineSeconds: { type: 'integer', minimum: 0 },
      calldata: { type: 'string', format: 'hex' },
      chainId: { type: 'integer', minimum: 1 },
    },
    required: ['router', 'tokenIn', 'tokenOut', 'amountIn', 'minAmountOut', 'calldata'],
  },
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.router,
      data: a.calldata,
      ...(a.chainId ? { chainId: a.chainId } : {}),
    }),
});

// --- Lending: deposit / borrow / repay share one underlying shape; declared inline (3 primitives, not 1 with mode flag). ---

const lendingSchema = {
  type: 'object' as const,
  properties: {
    pool: { type: 'string' as const, format: 'address' },
    asset: { type: 'string' as const, format: 'address' },
    amount: { type: 'string' as const, format: 'decimal' },
    onBehalfOf: { type: 'string' as const, format: 'address' },
    calldata: { type: 'string' as const, format: 'hex' },
    chainId: { type: 'integer' as const, minimum: 1 },
  },
  required: ['pool', 'asset', 'amount', 'calldata'],
};

interface LendingArgs {
  pool: string;
  asset: string;
  amount: string;
  onBehalfOf?: string;
  calldata: string;
  chainId?: number;
}

export const lendDeposit = definePrimitive<LendingArgs, { hash: string }>({
  name: 'lend.deposit',
  description: 'Deposit (supply) collateral to a V3-style lending pool (Aave, Compound…)',
  inputSchema: lendingSchema,
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.pool,
      data: a.calldata,
      ...(a.chainId ? { chainId: a.chainId } : {}),
    }),
});

export const lendBorrow = definePrimitive<LendingArgs, { hash: string }>({
  name: 'lend.borrow',
  description: 'Borrow against deposited collateral from a V3-style lending pool',
  inputSchema: lendingSchema,
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.pool,
      data: a.calldata,
      ...(a.chainId ? { chainId: a.chainId } : {}),
    }),
});

export const lendRepay = definePrimitive<LendingArgs, { hash: string }>({
  name: 'lend.repay',
  description: 'Repay a debt position to a V3-style lending pool',
  inputSchema: lendingSchema,
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.pool,
      data: a.calldata,
      ...(a.chainId ? { chainId: a.chainId } : {}),
    }),
});
