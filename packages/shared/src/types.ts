/**
 * Shared types used across all packages.
 * Keep this file under 200 LOC. Split by category if it grows.
 */

// --- JSON Schema (Draft 7 subset) ---
export type JSONSchema = {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  properties?: Record<string, JSONSchema>;
  required?: string[];
  items?: JSONSchema;
  enum?: readonly (string | number)[];
  format?: string;
  description?: string;
  default?: unknown;
  additionalProperties?: boolean | JSONSchema;
  minimum?: number;
  maximum?: number;
  pattern?: string;
};

// --- JWT (HS256) ---
export type Tier = 'free' | 'pro' | 'team' | 'enterprise';
export type Surface = 'portal' | 'sdk' | 'cli' | 'skill';

export interface JWTPayload {
  sub: string; // userId (UUID)
  tier: Tier;
  quotaRemaining: number; // ignored for tier !== 'free'
  iat: number;
  exp: number;
}

// --- Wallet primitives ---
export interface TxRequest {
  to: string;
  value?: string; // wei (decimal string)
  data?: string; // hex calldata
  gasLimit?: number;
  chainId?: number;
}

export interface TypedDataDomain {
  name?: string;
  version?: string;
  chainId?: number;
  verifyingContract?: string;
  salt?: string;
}
export interface TypedData {
  domain: TypedDataDomain;
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
}

export interface ConnectOpts {
  preferredWallet?: 'metamask' | 'coinbase' | 'privy' | 'walletconnect' | 'rainbowkit';
  chainId?: number;
}

// --- x402 ---
export interface X402PaymentIntent {
  treasury: string;
  asset: string; // USDC contract address
  chainId: number;
  amount: string; // human units, e.g. "5"
  memo: string; // userId reference
  expiresAt: string; // ISO date
}

export interface X402WebhookPayload {
  txHash: string;
  from: string;
  to: string; // treasury
  amount: string;
  asset: string;
  memo: string; // userId
  chainId: number;
  signature: string; // HMAC-SHA256 of body
}

// --- Detection (scanner output) ---
export interface DetectionResult {
  url: string;
  scannedAt: string;
  primitives: Array<{
    name: string;
    detected: boolean;
    confidence: number; // 0..1
    evidence: string[]; // e.g. ["0xE592...router", "wagmi.useConnect"]
  }>;
  walletAdapter?: 'wagmi' | 'walletconnect' | 'privy' | 'rainbowkit' | 'unknown';
  chains: number[];
  durationMs: number;
  /**
   * v0.2.5 — DOM features extracted by the L1 dom-parser. Optional for back-compat
   * (mock results in older tests omit this). Real `scan()` always populates it.
   * Using `unknown` here keeps the shared/ → scanner/ direction one-way (scanner
   * owns the rich type; shared exposes a structural placeholder).
   */
  domFeatures?: unknown;
  /**
   * v0.2.5 — WebMCP API calls detected by the L2 webmcp-detector. Same back-compat
   * stance as `domFeatures`.
   */
  webMCPCalls?: unknown;
}

// --- MCP server manifest (compatible with mcp-generator skill) ---
export interface MCPManifest {
  name: string;
  version: string;
  description: string;
  /**
   * v0.2.6+ — site origin URL the manifest was generated from. Used by the
   * MCP server runtime (Mode A emitter + mcp-host) to resolve relative
   * `tool.call.urlTemplate` values into absolute fetch URLs.
   */
  siteUrl?: string;
  tools: Array<{
    name: string;
    description: string;
    inputSchema: JSONSchema;
    outputSchema?: JSONSchema;
    serverCompatible: boolean;
    /** Per-tool monetization (optional). When set, emitter wraps tool with paidTool. */
    monetize?: Monetize;
    /** Provenance: where the tool came from. */
    extractedFrom?: 'web3-detector' | 'llm-analyze' | 'declarative-form' | 'imperative';
    /** Default confidence (used by honesty envelope when overriding the SDK default of 1). */
    confidence?: number;
    /**
     * v0.2.6+ — HTTP call template for site-specific tools extracted by the
     * LLM analyze pass. When present, the runtime substitutes `{var}` from
     * args, executes the request against `siteUrl + urlTemplate`, and
     * returns the response body inside the honesty envelope. Absent for
     * SDK primitives (which have built-in execution).
     */
    call?: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; urlTemplate: string; bodyTemplate?: Record<string, unknown> };
  }>;
  /** Optional ed25519 signature over the canonical manifest (Mode A self-host). */
  signature?: string;
  /** Optional publisher pubkey (hex), advertised here as a cache for DNS-TXT. */
  pubkey?: string;
}

// --- Monetization (per-tool x402 USDC) ---
export interface Monetize {
  /** Price per call in micro-USDC (1_000_000 = $1). 0 = free. */
  priceMicroUsdc: number;
  /** Wallet address that receives the owner's share of each paid call. */
  payTo: string;
  /** Chain id for the payment rail (default 8453 = Base). */
  chainId?: number;
}

// --- Mode B hosted domain config ---
export type DeliveryMode = 'self-host' | 'hosted-proxy';

export interface HostedDomainConfig {
  domain: string;
  ownerUserId: string;
  payTo: string;
  chainId: number;
  manifest: MCPManifest;
  signature?: string;
  status: 'active' | 'paused';
}

// --- Generic LLM-extracted tool (input shape for emit + scanner.analyze) ---
export type ToolSource =
  | 'existing-webmcp'
  | 'form'
  | 'button'
  | 'navigation'
  | 'table'
  | 'structured-data'
  | 'bundle-pattern';

export interface GenericToolPrimitive {
  name: string;
  description: string;
  inputSchema: JSONSchema;
  outputSchema?: JSONSchema;
  semantics: 'read' | 'write' | 'compute';
  call?: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; urlTemplate: string; bodyTemplate?: Record<string, unknown> };
  proposedPrice?: { priceMicroUsdc: number; chainId?: number };
  confidence: number;
  /** v0.2.5 — provenance: which extraction layer produced this tool. */
  source?: ToolSource;
  /** v0.2.5 — short snippet (≤80 chars) showing what signal in the page produced this tool. */
  sourceEvidence?: string;
}
