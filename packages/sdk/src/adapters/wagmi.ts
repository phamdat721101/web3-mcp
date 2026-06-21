/**
 * Wagmi v2 adapter. Wraps `@wagmi/core` actions. SDK consumer installs `wagmi` + `viem`.
 *
 * Kept duck-typed so the SDK builds without wagmi installed; consumers who don't use
 * wagmi never pay the bundle cost.
 */

import { WebMCPError, type ConnectOpts, type TxRequest, type TypedData, type WalletAdapter } from '@webmcp/shared';

export interface WagmiCoreLike {
  getAccount: () => { address?: string; chainId?: number };
  connect: (config: { connector: unknown }) => Promise<{ accounts: readonly string[]; chainId: number }>;
  disconnect: () => Promise<void>;
  switchChain: (config: { chainId: number }) => Promise<unknown>;
  sendTransaction: (config: TxRequest) => Promise<`0x${string}`>;
  signMessage: (config: { message: string }) => Promise<`0x${string}`>;
  signTypedData: (config: TypedData) => Promise<`0x${string}`>;
}

export interface WagmiAdapterOpts {
  /** Pass the result of `import('@wagmi/core')` (or your initialized wagmi config). */
  wagmi: WagmiCoreLike;
  /** Optional connector to prefer (e.g. wagmi.injected()). */
  connector?: unknown;
}

export function createWagmiAdapter(opts: WagmiAdapterOpts): WalletAdapter {
  const { wagmi } = opts;
  return {
    id: 'wagmi-v2',
    async connect(connectOpts?: ConnectOpts) {
      if (!opts.connector) {
        throw new WebMCPError('VALIDATION_FAILED', 'wagmi adapter requires a `connector`');
      }
      const { accounts, chainId } = await wagmi.connect({ connector: opts.connector });
      void connectOpts; // wagmi connector dictates the choice
      const address = accounts[0];
      if (!address) throw new WebMCPError('UPSTREAM_FAILED', 'wagmi.connect returned no account');
      return { address, chainId };
    },
    disconnect: () => wagmi.disconnect(),
    async getAddress() {
      return wagmi.getAccount().address ?? null;
    },
    async getChainId() {
      const c = wagmi.getAccount().chainId;
      if (typeof c !== 'number') throw new WebMCPError('NOT_AUTHENTICATED', 'No wallet connected');
      return c;
    },
    async switchChain(chainId) {
      await wagmi.switchChain({ chainId });
    },
    async sendTransaction(tx) {
      const hash = await wagmi.sendTransaction(tx);
      return { hash };
    },
    signMessage: (message) => wagmi.signMessage({ message }),
    signTypedData: (td) => wagmi.signTypedData(td),
  };
}
