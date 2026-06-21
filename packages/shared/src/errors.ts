/**
 * Single error class for the entire system.
 * HTTP layer maps `code → status` exactly once. Never `throw new Error(...)`.
 */

export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'NOT_AUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'QUOTA_EXHAUSTED'
  | 'PAYMENT_REQUIRED'
  | 'RATE_LIMITED'
  | 'BROWSER_ONLY'
  | 'ADAPTER_NOT_CONFIGURED'
  | 'UPSTREAM_FAILED'
  | 'INTERNAL';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  NOT_AUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  QUOTA_EXHAUSTED: 402,
  PAYMENT_REQUIRED: 402,
  RATE_LIMITED: 429,
  BROWSER_ONLY: 422,
  ADAPTER_NOT_CONFIGURED: 412,
  UPSTREAM_FAILED: 502,
  INTERNAL: 500,
};

export class WebMCPError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'WebMCPError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.details = details;
  }

  /** RFC-7807 problem+json body */
  toProblem(): Record<string, unknown> {
    return {
      type: `https://web3-webmcp.phamnim.dev/errors/${this.code.toLowerCase()}`,
      title: this.code,
      status: this.status,
      detail: this.message,
      ...(this.details ?? {}),
    };
  }
}

export function isWebMCPError(e: unknown): e is WebMCPError {
  return e instanceof WebMCPError;
}
