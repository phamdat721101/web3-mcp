/**
 * Static-fetch scanner detector configuration — DATA, not code.
 *
 * Adding a new detector = appending one entry to DETECTORS.
 * Adding a new wallet adapter = one entry to WALLET_ADAPTERS.
 * Adding a new chain = one entry to CHAIN_HINTS.
 *
 * NOTE: this used to be detectors.json. Moved to .ts because Node ESM caches
 * JSON imports at the loader level and tsx watch does not reliably re-emit them
 * on edit, leading to "I changed detectors.json but the running API still uses
 * the old version" bug. TypeScript modules get proper hot-reload via tsx watch.
 */

export interface DetectorRule {
  name: string;
  weight?: number;
  anyOf?: {
    addressesLower?: string[];
    patterns?: string[];
    imports?: string[];
  };
}

export interface WalletAdapterRule {
  name: 'wagmi' | 'rainbowkit' | 'privy' | 'walletconnect';
  patterns: string[];
}

export const DETECTORS: readonly DetectorRule[] = [
  {
    name: 'wallet.connect',
    weight: 1.0,
    anyOf: {
      imports: ['wagmi', '@privy-io/react-auth', '@walletconnect/sign-client', '@rainbow-me/rainbowkit', 'ethers', 'viem'],
      patterns: ['useConnect\\(', 'ConnectButton', 'WalletConnectModal', 'Web3Modal', 'BrowserProvider'],
    },
  },
  {
    name: 'wallet.disconnect',
    weight: 0.5,
    anyOf: { patterns: ['useDisconnect\\(', 'disconnect\\(\\)'] },
  },
  {
    name: 'chain.switch',
    weight: 1.0,
    anyOf: { patterns: ['wallet_switchEthereumChain', 'switchChain\\(', 'chains:\\s*\\['] },
  },
  {
    name: 'tx.send',
    weight: 1.0,
    anyOf: { patterns: ['eth_sendTransaction', 'sendTransaction\\(', 'writeContract\\('] },
  },
  {
    name: 'tx.signMessage',
    weight: 0.5,
    anyOf: { patterns: ['personal_sign', 'signMessage\\('] },
  },
  {
    name: 'tx.signTypedData',
    weight: 1.0,
    anyOf: { patterns: ['eth_signTypedData', 'signTypedData\\(', 'EIP712', 'EIP-712'] },
  },
  {
    name: 'payment.send',
    weight: 0.7,
    anyOf: { patterns: ['0xa9059cbb', '\\btransfer\\(\\s*address[^,)]*,\\s*uint256\\s*\\)', '\\bUSDC\\b', '\\bUSDT\\b', '\\bRLUSD\\b'] },
  },
  {
    name: 'payment.x402',
    weight: 1.0,
    anyOf: { patterns: ['402\\s*Payment Required', 'X-PAYMENT', 'x402-USDC', '@phamnim/n-payment', '/api/.*x402'] },
  },
  {
    name: 'swap.execute',
    weight: 1.0,
    anyOf: {
      addressesLower: [
        '0xe592427a0aece92de3edee1f18e0157c05861564',
        '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45',
        '0x9008d19f58aabd9ed0d60971565aa8510560ab41',
        '0xd9e1ce17f2641f24ae83637ab66a2cca9c378b9f',
      ],
      patterns: ['\\bexactInputSingle\\b', '\\bswapExactTokensFor[A-Z]\\w+', '0x414bf389', '0x38ed1739', '\\bUniswapV[23]\\b', '@uniswap/sdk'],
    },
  },
  {
    name: 'lend.deposit',
    weight: 1.0,
    anyOf: {
      addressesLower: [
        '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2',
        '0x794a61358d6845594f94dc1db02a252b5b4814ad',
        '0xc3d688b66703497daa19211eedff47f25384cdc3',
      ],
      patterns: ['@aave/contract-helpers', '@aave/protocol', '\\bAavePool\\b', '0x617ba037', '\\bsupply\\(\\s*address[^,)]*,\\s*uint256'],
    },
  },
  {
    name: 'lend.borrow',
    weight: 1.0,
    anyOf: { patterns: ['\\bborrow\\(\\s*address[^,)]*,\\s*uint256[^,)]*,\\s*uint256', '0xa415bcad', '@aave/contract-helpers'] },
  },
  {
    name: 'lend.repay',
    weight: 1.0,
    anyOf: { patterns: ['\\brepay\\(\\s*address[^,)]*,\\s*uint256[^,)]*,\\s*uint256', '0x573ade81'] },
  },
  {
    name: 'nft.buy',
    weight: 1.0,
    anyOf: {
      addressesLower: ['0x00000000000000adc04c56bf30ac9d3c0aaf14dc', '0x39da41747a83aee658334415666f3ef92dd0d541'],
      patterns: ['\\bSeaport\\b', '\\bfulfillBasicOrder\\b', '\\bfulfillAdvancedOrder\\b', '@opensea/seaport', '0xfb0f3ee1'],
    },
  },
  {
    name: 'nft.list',
    weight: 0.9,
    anyOf: { patterns: ['\\bcreateListing\\b', '\\bsetApprovalForAll\\(', '0xa22cb465'] },
  },
  {
    name: 'nft.transfer',
    weight: 0.9,
    anyOf: { patterns: ['\\bsafeTransferFrom\\(\\s*address[^,)]*,\\s*address', '0x42842e0e', '0xb88d4fde'] },
  },
  {
    name: 'bridge.send',
    weight: 1.0,
    anyOf: {
      addressesLower: ['0x66a71dcef29a0ffbdbe3c6a460a3b5bc225cd675', '0x7e74b3c30a1ff0c08c0c180e5dc9c1f48add9d8d'],
      patterns: ['@layerzerolabs', '\\blzReceive\\b', '\\blzSend\\b', '@wormhole-foundation', '\\bpublishMessage\\b', 'across-protocol', '\\bspokePool\\b'],
    },
  },
  {
    name: 'dao.vote',
    weight: 1.0,
    anyOf: { patterns: ['snapshot\\.org/#', 'snapshot\\.box/', 'tally\\.xyz/', '\\bcastVote\\(', '\\bgovernanceTokenVote\\b', '0x56781388'] },
  },
  {
    name: 'stake.deposit',
    weight: 1.0,
    anyOf: {
      addressesLower: [
        '0xae7ab96520de3a18e5e111b5eaab095312d7fe84',
        '0xae78736cd615f374d3085123a210448e74fc6393',
        '0x858646372cc42e1a627fce94aa7a7033e7cf075a',
      ],
      patterns: ['\\bstETH\\b', '\\bEigenLayer\\b', '@lidofinance', '\\brEth\\b', '0xa1903eab'],
    },
  },
  {
    name: 'stake.withdraw',
    weight: 0.7,
    anyOf: { patterns: ['\\bunstake\\(', '\\bclaimWithdrawal\\(', '\\brequestWithdrawal\\('] },
  },
  {
    name: 'reputation.read',
    weight: 1.0,
    anyOf: { patterns: ['\\bERC-?8004\\b', '\\bAgentVisa\\b', '\\bgetReputation\\(', 'agent-identity'] },
  },
];

export const WALLET_ADAPTERS: readonly WalletAdapterRule[] = [
  { name: 'wagmi', patterns: ['from\\s+[\'"]wagmi[\'"]', '["\']wagmi[\'"]\\s*:', 'wagmi/dist', 'createConfig\\(.*chains:'] },
  { name: 'rainbowkit', patterns: ['@rainbow-me/rainbowkit', 'rainbowkit/dist', 'RainbowKitProvider', 'ConnectButton\\.Custom'] },
  { name: 'privy', patterns: ['@privy-io/react-auth', 'PrivyProvider', 'privy-app-id', 'usePrivy\\('] },
  { name: 'walletconnect', patterns: ['@walletconnect/', 'Web3Modal', 'walletconnect-bridge', '@reown/appkit'] },
];

export const CHAIN_HINTS: Record<string, readonly string[]> = {
  '1': ['mainnet.infura.io', 'rpc.ankr.com/eth', 'cloudflare-eth.com', '"chainId":\\s*1\\b'],
  '8453': ['mainnet.base.org', 'base.gateway.tenderly.co', '"chainId":\\s*8453\\b'],
  '42161': ['arb1.arbitrum.io', 'arbitrum.gateway', '"chainId":\\s*42161\\b'],
  '10': ['mainnet.optimism.io', 'optimism.gateway', '"chainId":\\s*10\\b'],
  '137': ['polygon-rpc.com', 'polygon.gateway', '"chainId":\\s*137\\b'],
  '56': ['bsc-dataseed', 'binance.org', '"chainId":\\s*56\\b'],
  '100': ['rpc.gnosischain', 'gnosis.gateway', '"chainId":\\s*100\\b'],
  '1101': ['zkevm-rpc.com', 'polygon-zkevm', '"chainId":\\s*1101\\b'],
};
