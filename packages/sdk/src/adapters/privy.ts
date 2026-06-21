/**
 * Privy adapter. Privy's React hooks return a wallet object with provider methods;
 * the consumer passes that object in. SDK never imports Privy directly.
 */

import { WebMCPError, type TxRequest, type TypedData, type WalletAdapter } from '@webmcp/shared';

export interface PrivyWalletLike {
  address?: string;
  chainId?: number | string;
  /** Privy embedded wallet exposes an EIP-1193 provider. */
  getEthereumProvider: () => Promise<EthereumProvider>;
  switchChain?: (chainId: number) => Promise<void>;
  disconnect?: () => Promise<void>;
}

interface EthereumProvider {
  request: <T = unknown>(args: { method: string; params?: unknown[] }) => Promise<T>;
}

export interface PrivyAdapterOpts {
  wallet: PrivyWalletLike;
  /** When wallet.address is missing, login() should be invoked by your UI before connect. */
  login?: () => Promise<void>;
}

export function createPrivyAdapter(opts: PrivyAdapterOpts): WalletAdapter {
  const { wallet } = opts;
  const requireAddr = () => {
    if (!wallet.address) throw new WebMCPError('NOT_AUTHENTICATED', 'Privy wallet not connected');
    return wallet.address;
  };
  const cid = () => Number(wallet.chainId ?? 1);

  return {
    id: 'privy',
    async connect() {
      if (!wallet.address && opts.login) await opts.login();
      const address = requireAddr();
      return { address, chainId: cid() };
    },
    async disconnect() {
      await wallet.disconnect?.();
    },
    async getAddress() {
      return wallet.address ?? null;
    },
    async getChainId() {
      return cid();
    },
    async switchChain(chainId) {
      if (!wallet.switchChain) {
        throw new WebMCPError('UPSTREAM_FAILED', 'Privy wallet does not support switchChain');
      }
      await wallet.switchChain(chainId);
    },
    async sendTransaction(tx: TxRequest) {
      const provider = await wallet.getEthereumProvider();
      const hash = await provider.request<`0x${string}`>({
        method: 'eth_sendTransaction',
        params: [tx],
      });
      return { hash };
    },
    async signMessage(message) {
      const provider = await wallet.getEthereumProvider();
      return provider.request({ method: 'personal_sign', params: [message, requireAddr()] });
    },
    async signTypedData(td: TypedData) {
      const provider = await wallet.getEthereumProvider();
      return provider.request({
        method: 'eth_signTypedData_v4',
        params: [requireAddr(), JSON.stringify(td)],
      });
    },
  };
}
