/**
 * RainbowKit is a UI shell over wagmi. Adapter composes the wagmi adapter — zero new logic.
 * This is the SOLID payoff: 4 wallet integrations, only 3 unique adapters worth of code.
 */

export { createWagmiAdapter as createRainbowKitAdapter } from './wagmi.js';
