/**
 * Reusable mock WalletAdapter — keeps adapter-contract tests DRY.
 * Exported under tests-only path; not part of public surface.
 */

import type { TxRequest, TypedData, WalletAdapter } from '@webmcp/shared';

export function createMockAdapter(overrides: Partial<WalletAdapter> = {}): WalletAdapter {
  let address: string | null = '0x0000000000000000000000000000000000000abc';
  let chainId = 1;
  return {
    id: 'mock',
    async connect() {
      return { address: address!, chainId };
    },
    async disconnect() {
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
      void tx;
      return { hash: '0xdeadbeef' };
    },
    async signMessage(m) {
      return `0xsig-${m.slice(0, 8)}`;
    },
    async signTypedData(td: TypedData) {
      return `0xsig-typed-${td.primaryType}`;
    },
    ...overrides,
  };
}
