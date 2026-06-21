/**
 * Primitives 1-3: wallet.connect, wallet.disconnect, chain.switch.
 * All use definePrimitive (NO copy-paste boilerplate). All browser-only (need adapter).
 */

import { definePrimitive, requireAdapter } from '@webmcp/shared';

export const walletConnect = definePrimitive<
  { preferredWallet?: 'metamask' | 'coinbase' | 'privy' | 'walletconnect' | 'rainbowkit' },
  { address: string; chainId: number }
>({
  name: 'wallet.connect',
  description: 'Connect a wallet and return the address + chainId',
  inputSchema: {
    type: 'object',
    properties: {
      preferredWallet: {
        type: 'string',
        enum: ['metamask', 'coinbase', 'privy', 'walletconnect', 'rainbowkit'],
      },
    },
  },
  outputSchema: {
    type: 'object',
    properties: { address: { type: 'string' }, chainId: { type: 'number' } },
    required: ['address', 'chainId'],
  },
  serverCompatible: false,
  execute: (args, ctx) => requireAdapter(ctx.adapter).connect(args),
});

export const walletDisconnect = definePrimitive<Record<string, never>, { ok: true }>({
  name: 'wallet.disconnect',
  description: 'Disconnect the current wallet',
  inputSchema: { type: 'object' },
  serverCompatible: false,
  execute: async (_a, ctx) => {
    await requireAdapter(ctx.adapter).disconnect();
    return { ok: true };
  },
});

export const chainSwitch = definePrimitive<{ chainId: number }, { chainId: number }>({
  name: 'chain.switch',
  description: 'Switch the connected wallet to a specific chain',
  inputSchema: {
    type: 'object',
    properties: { chainId: { type: 'integer', minimum: 1 } },
    required: ['chainId'],
  },
  serverCompatible: false,
  execute: async ({ chainId }, ctx) => {
    await requireAdapter(ctx.adapter).switchChain(chainId);
    return { chainId };
  },
});
