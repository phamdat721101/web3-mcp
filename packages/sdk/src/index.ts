/**
 * @phamnim/web3-webmcp — public SDK surface.
 * Re-exports from @webmcp/shared so consumers have one entry point.
 */

export {
  WebMCPError,
  isWebMCPError,
  definePrimitive,
  requireAdapter,
  type Primitive,
  type PrimitiveContext,
  type PrimitiveSpec,
  type WalletAdapter,
  type ConnectOpts,
  type TxRequest,
  type TypedData,
  type TypedDataDomain,
  type JSONSchema,
  type Tier,
  type Surface,
  type DetectionResult,
  type MCPManifest,
} from '@webmcp/shared';

export {
  initWeb3WebMCP,
  registerWeb3Tool,
  getRegisteredPrimitives,
  resetRegistryForTests,
  type InitOptions,
} from './imperative/register.js';

export { parseDeclarativeForms } from './declarative/parser.js';
export { allPrimitives } from './primitives/index.js';
export {
  buildManifest,
  emitMCPServer,
  emitWellKnown,
  emitBrowserBundle,
  emitDeploymentReadme,
  emitBundle,
  emitWorkflows,
  emitDecisionTree,
  emitAgentBriefing,
  emitSitemap,
  type EmitOpts,
  type BundleOpts,
  type BundleFiles,
} from './emitter/index.js';
