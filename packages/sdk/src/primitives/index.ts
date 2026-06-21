/**
 * The canonical 15-primitive catalog (some categories ship multiple tools).
 * Adding a new primitive: add to the right category file, then append to allPrimitives.
 * NEVER copy-paste boilerplate; every primitive is `definePrimitive(...)`.
 */

import type { Primitive } from '@webmcp/shared';
import { walletConnect, walletDisconnect, chainSwitch } from './wallet.js';
import { txSend, txSignMessage, txSignTypedData } from './tx.js';
import { paymentSend, paymentX402 } from './payment.js';
import { swapExecute, lendDeposit, lendBorrow, lendRepay } from './defi.js';
import { nftBuy, nftList, nftTransfer } from './nft.js';
import { bridgeSend, daoVote, stakeDeposit, stakeWithdraw, reputationRead } from './governance.js';

export const allPrimitives: readonly Primitive[] = [
  walletConnect,
  walletDisconnect,
  chainSwitch,
  txSend,
  txSignMessage,
  txSignTypedData,
  paymentSend,
  paymentX402,
  swapExecute,
  lendDeposit,
  lendBorrow,
  lendRepay,
  nftBuy,
  nftList,
  nftTransfer,
  bridgeSend,
  daoVote,
  stakeDeposit,
  stakeWithdraw,
  reputationRead,
];

export {
  walletConnect,
  walletDisconnect,
  chainSwitch,
  txSend,
  txSignMessage,
  txSignTypedData,
  paymentSend,
  paymentX402,
  swapExecute,
  lendDeposit,
  lendBorrow,
  lendRepay,
  nftBuy,
  nftList,
  nftTransfer,
  bridgeSend,
  daoVote,
  stakeDeposit,
  stakeWithdraw,
  reputationRead,
};
