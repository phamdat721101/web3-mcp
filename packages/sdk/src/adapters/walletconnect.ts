/**
 * WalletConnect v2 adapter. Wraps `@walletconnect/sign-client`.
 * Consumer is expected to wire the WC client; we just translate to WalletAdapter shape.
 */

import { WebMCPError, type TxRequest, type TypedData, type WalletAdapter } from '@webmcp/shared';

export interface WalletConnectClientLike {
  request: <T = unknown>(params: { topic: string; chainId: string; request: { method: string; params: unknown } }) => Promise<T>;
  connect: (params: unknown) => Promise<{ topic: string; namespaces: { eip155: { accounts: string[] } } }>;
  disconnect: (params: { topic: string; reason: { code: number; message: string } }) => Promise<void>;
}

export interface WCAdapterOpts {
  client: WalletConnectClientLike;
  topic?: string;
  defaultChainId: number;
  /** Pass the connect-params shape your WC builder expects; we don't prescribe. */
  connectParams?: unknown;
}

function caip(chainId: number): string {
  return `eip155:${chainId}`;
}

export function createWalletConnectAdapter(opts: WCAdapterOpts): WalletAdapter {
  let topic = opts.topic;
  let chainId = opts.defaultChainId;
  let address: string | null = null;

  return {
    id: 'walletconnect-v2',
    async connect() {
      const result = await opts.client.connect(opts.connectParams);
      topic = result.topic;
      const acct = result.namespaces.eip155.accounts[0];
      if (!acct) throw new WebMCPError('UPSTREAM_FAILED', 'WalletConnect returned no account');
      // CAIP-10: eip155:1:0xabc...
      const parts = acct.split(':');
      const cidStr = parts[1];
      const addr = parts[2];
      if (!cidStr || !addr) throw new WebMCPError('UPSTREAM_FAILED', `Bad CAIP-10: ${acct}`);
      chainId = Number(cidStr);
      address = addr;
      return { address, chainId };
    },
    async disconnect() {
      if (!topic) return;
      await opts.client.disconnect({ topic, reason: { code: 6000, message: 'user disconnect' } });
      topic = undefined;
      address = null;
    },
    async getAddress() {
      return address;
    },
    async getChainId() {
      return chainId;
    },
    async switchChain(c) {
      chainId = c;
    },
    async sendTransaction(tx: TxRequest) {
      if (!topic) throw new WebMCPError('NOT_AUTHENTICATED', 'WC not connected');
      const hash = await opts.client.request<`0x${string}`>({
        topic,
        chainId: caip(tx.chainId ?? chainId),
        request: { method: 'eth_sendTransaction', params: [tx] },
      });
      return { hash };
    },
    async signMessage(message) {
      if (!topic) throw new WebMCPError('NOT_AUTHENTICATED', 'WC not connected');
      return opts.client.request({
        topic,
        chainId: caip(chainId),
        request: { method: 'personal_sign', params: [message, address] },
      });
    },
    async signTypedData(td: TypedData) {
      if (!topic) throw new WebMCPError('NOT_AUTHENTICATED', 'WC not connected');
      return opts.client.request({
        topic,
        chainId: caip(chainId),
        request: { method: 'eth_signTypedData_v4', params: [address, JSON.stringify(td)] },
      });
    },
  };
}
