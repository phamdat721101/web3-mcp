/**
 * Primitives 4-6: tx.send, tx.signMessage, tx.signTypedData (EIP-712).
 * All browser-only (wallet popups are inherently page-coupled).
 */

import { definePrimitive, requireAdapter, type TypedData } from '@webmcp/shared';

export const txSend = definePrimitive<
  { to: string; value?: string; data?: string; gasLimit?: number; chainId?: number },
  { hash: string }
>({
  name: 'tx.send',
  description: 'Send a raw EVM transaction',
  inputSchema: {
    type: 'object',
    properties: {
      to: { type: 'string', format: 'address' },
      value: { type: 'string', format: 'decimal' },
      data: { type: 'string', format: 'hex' },
      gasLimit: { type: 'integer', minimum: 21000 },
      chainId: { type: 'integer', minimum: 1 },
    },
    required: ['to'],
    additionalProperties: false,
  },
  serverCompatible: false,
  execute: (tx, ctx) => requireAdapter(ctx.adapter).sendTransaction(tx),
});

export const txSignMessage = definePrimitive<{ message: string }, { signature: string }>({
  name: 'tx.signMessage',
  description: 'Sign an arbitrary string message with the connected wallet',
  inputSchema: {
    type: 'object',
    properties: { message: { type: 'string' } },
    required: ['message'],
  },
  serverCompatible: false,
  execute: async ({ message }, ctx) => ({
    signature: await requireAdapter(ctx.adapter).signMessage(message),
  }),
});

export const txSignTypedData = definePrimitive<TypedData, { signature: string }>({
  name: 'tx.signTypedData',
  description: 'Sign EIP-712 typed data with the connected wallet',
  inputSchema: {
    type: 'object',
    properties: {
      domain: { type: 'object' },
      types: { type: 'object' },
      primaryType: { type: 'string' },
      message: { type: 'object' },
    },
    required: ['domain', 'types', 'primaryType', 'message'],
  },
  serverCompatible: false,
  execute: async (td, ctx) => ({ signature: await requireAdapter(ctx.adapter).signTypedData(td) }),
});
