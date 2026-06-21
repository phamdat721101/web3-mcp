/**
 * Primitives 12-15: bridge.send, dao.vote, stake.{deposit,withdraw}, reputation.read (ERC-8004).
 * `reputation.read` is the only one with serverCompatible=true (read-only, no signing).
 */

import { definePrimitive, requireAdapter, WebMCPError } from '@webmcp/shared';

export const bridgeSend = definePrimitive<
  {
    bridge: 'layerzero' | 'wormhole' | 'hop' | 'across';
    fromChainId: number;
    toChainId: number;
    asset: string;
    amount: string;
    recipient: string;
    calldata: string;
    contract: string;
  },
  { hash: string }
>({
  name: 'bridge.send',
  description: 'Bridge an asset cross-chain via LayerZero / Wormhole / Hop / Across',
  inputSchema: {
    type: 'object',
    properties: {
      bridge: { type: 'string', enum: ['layerzero', 'wormhole', 'hop', 'across'] },
      fromChainId: { type: 'integer', minimum: 1 },
      toChainId: { type: 'integer', minimum: 1 },
      asset: { type: 'string', format: 'address' },
      amount: { type: 'string', format: 'decimal' },
      recipient: { type: 'string', format: 'address' },
      contract: { type: 'string', format: 'address' },
      calldata: { type: 'string', format: 'hex' },
    },
    required: ['bridge', 'fromChainId', 'toChainId', 'asset', 'amount', 'recipient', 'contract', 'calldata'],
  },
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.contract,
      data: a.calldata,
      chainId: a.fromChainId,
    }),
});

export const daoVote = definePrimitive<
  {
    space: string;
    proposalId: string;
    choice: number | number[];
    /** Snapshot signs typed data; on-chain DAOs use sendTransaction. SDK supports both. */
    mode: 'snapshot' | 'onchain';
    typedData?: import('@webmcp/shared').TypedData;
    contract?: string;
    calldata?: string;
    chainId?: number;
  },
  { signature?: string; hash?: string }
>({
  name: 'dao.vote',
  description: 'Cast a governance vote — Snapshot (off-chain typed-data) or on-chain (Tally/Compound)',
  inputSchema: {
    type: 'object',
    properties: {
      space: { type: 'string' },
      proposalId: { type: 'string' },
      choice: {},
      mode: { type: 'string', enum: ['snapshot', 'onchain'] },
      typedData: { type: 'object' },
      contract: { type: 'string', format: 'address' },
      calldata: { type: 'string', format: 'hex' },
      chainId: { type: 'integer', minimum: 1 },
    },
    required: ['space', 'proposalId', 'choice', 'mode'],
  },
  serverCompatible: false,
  execute: async (a, ctx) => {
    const adapter = requireAdapter(ctx.adapter);
    if (a.mode === 'snapshot') {
      if (!a.typedData) throw new WebMCPError('VALIDATION_FAILED', 'snapshot mode requires typedData');
      return { signature: await adapter.signTypedData(a.typedData) };
    }
    if (!a.contract || !a.calldata) {
      throw new WebMCPError('VALIDATION_FAILED', 'onchain mode requires contract + calldata');
    }
    return adapter.sendTransaction({
      to: a.contract,
      data: a.calldata,
      ...(a.chainId ? { chainId: a.chainId } : {}),
    });
  },
});

const stakingArgs = {
  type: 'object' as const,
  properties: {
    contract: { type: 'string' as const, format: 'address' },
    asset: { type: 'string' as const, format: 'address' },
    amount: { type: 'string' as const, format: 'decimal' },
    calldata: { type: 'string' as const, format: 'hex' },
    chainId: { type: 'integer' as const, minimum: 1 },
  },
  required: ['contract', 'asset', 'amount', 'calldata'],
};

interface StakingArgs {
  contract: string;
  asset: string;
  amount: string;
  calldata: string;
  chainId?: number;
}

export const stakeDeposit = definePrimitive<StakingArgs, { hash: string }>({
  name: 'stake.deposit',
  description: 'Stake an asset (Lido stETH, EigenLayer, Rocket Pool…)',
  inputSchema: stakingArgs,
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.contract,
      data: a.calldata,
      ...(a.chainId ? { chainId: a.chainId } : {}),
    }),
});

export const stakeWithdraw = definePrimitive<StakingArgs, { hash: string }>({
  name: 'stake.withdraw',
  description: 'Withdraw staked assets',
  inputSchema: stakingArgs,
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.contract,
      data: a.calldata,
      ...(a.chainId ? { chainId: a.chainId } : {}),
    }),
});

/**
 * reputation.read — ERC-8004 / Celo Agent Visa. Read-only; works server-side.
 * Real impl needs a JSON-RPC URL and parses on-chain reputation registry.
 * For v0.1 we surface a structured `not-implemented` so the schema is locked-in.
 */
export const reputationRead = definePrimitive<
  { registry: string; subject: string; chainId: number; rpcUrl?: string },
  { score: number; rawAttestations: number; lastUpdated: string | null }
>({
  name: 'reputation.read',
  description: 'Read ERC-8004 reputation/identity attestations for a subject',
  inputSchema: {
    type: 'object',
    properties: {
      registry: { type: 'string', format: 'address' },
      subject: { type: 'string', format: 'address' },
      chainId: { type: 'integer', minimum: 1 },
      rpcUrl: { type: 'string', format: 'uri' },
    },
    required: ['registry', 'subject', 'chainId'],
  },
  serverCompatible: true,
  // The SDK exports the schema; consumers wire a custom execute via registerWeb3Tool override
  // or install `@phamnim/n-payment` whose helper provides the canonical reader. Avoids
  // bloating SDK with viem RPC code in v0.1.
  execute: async () => {
    throw new WebMCPError(
      'UPSTREAM_FAILED',
      'reputation.read default impl pending; pass a custom execute or install @phamnim/n-payment helper',
    );
  },
});
