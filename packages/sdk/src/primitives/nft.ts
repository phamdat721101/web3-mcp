/**
 * Primitive 11: nft.buy, nft.list, nft.transfer.
 * Seaport / Blur compatible — calldata-driven. SDK orchestrates WalletAdapter only.
 */

import { definePrimitive, requireAdapter } from '@webmcp/shared';

const nftMarketArgs = {
  type: 'object' as const,
  properties: {
    marketplace: { type: 'string' as const, format: 'address' },
    contract: { type: 'string' as const, format: 'address' },
    tokenId: { type: 'string' as const },
    price: { type: 'string' as const, format: 'decimal' },
    calldata: { type: 'string' as const, format: 'hex' },
    chainId: { type: 'integer' as const, minimum: 1 },
  },
  required: ['marketplace', 'contract', 'tokenId', 'calldata'],
};

interface NFTMarketArgs {
  marketplace: string;
  contract: string;
  tokenId: string;
  price?: string;
  calldata: string;
  chainId?: number;
}

export const nftBuy = definePrimitive<NFTMarketArgs, { hash: string }>({
  name: 'nft.buy',
  description: 'Buy an NFT via a Seaport-compatible marketplace',
  inputSchema: nftMarketArgs,
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.marketplace,
      data: a.calldata,
      ...(a.price ? { value: a.price } : {}),
      ...(a.chainId ? { chainId: a.chainId } : {}),
    }),
});

export const nftList = definePrimitive<NFTMarketArgs, { hash: string }>({
  name: 'nft.list',
  description: 'List an NFT for sale on a Seaport-compatible marketplace',
  inputSchema: nftMarketArgs,
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.marketplace,
      data: a.calldata,
      ...(a.chainId ? { chainId: a.chainId } : {}),
    }),
});

export const nftTransfer = definePrimitive<
  { contract: string; to: string; tokenId: string; calldata: string; chainId?: number },
  { hash: string }
>({
  name: 'nft.transfer',
  description: 'Transfer an NFT to another address',
  inputSchema: {
    type: 'object',
    properties: {
      contract: { type: 'string', format: 'address' },
      to: { type: 'string', format: 'address' },
      tokenId: { type: 'string' },
      calldata: { type: 'string', format: 'hex' },
      chainId: { type: 'integer', minimum: 1 },
    },
    required: ['contract', 'to', 'tokenId', 'calldata'],
  },
  serverCompatible: false,
  execute: (a, ctx) =>
    requireAdapter(ctx.adapter).sendTransaction({
      to: a.contract,
      data: a.calldata,
      ...(a.chainId ? { chainId: a.chainId } : {}),
    }),
});
