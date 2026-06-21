/**
 * THE single WalletAdapter interface. 4 concrete implementations (wagmi, walletconnect, privy, rainbowkit).
 * Primitives MUST receive an adapter via PrimitiveContext — never import a concrete adapter.
 */

import { WebMCPError } from './errors.js';
import type { ConnectOpts, TxRequest, TypedData } from './types.js';

export interface WalletAdapter {
  /** Human-readable name, e.g. 'wagmi-v2'. */
  readonly id: string;

  connect(opts?: ConnectOpts): Promise<{ address: string; chainId: number }>;
  disconnect(): Promise<void>;
  getAddress(): Promise<string | null>;
  getChainId(): Promise<number>;
  switchChain(chainId: number): Promise<void>;

  sendTransaction(tx: TxRequest): Promise<{ hash: string }>;
  signMessage(message: string): Promise<string>;
  signTypedData(td: TypedData): Promise<string>;
}

/** Throws ADAPTER_NOT_CONFIGURED if not set — keeps null-checks out of every primitive. */
export function requireAdapter(adapter: WalletAdapter | undefined): WalletAdapter {
  if (!adapter) {
    throw new WebMCPError('ADAPTER_NOT_CONFIGURED', 'No WalletAdapter set on PrimitiveContext');
  }
  return adapter;
}
