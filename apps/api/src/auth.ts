/**
 * Auth + quota — central place for JWT issuance, Privy-token verification, and the
 * atomic free-tier decrement. Used by routes.ts.
 */

import { createHash } from 'node:crypto';
import { issueJWT, verifyJWT, WebMCPError, type JWTPayload, type Surface, type Tier } from '@webmcp/shared';
import type { Context, MiddlewareHandler } from 'hono';
import { pool, withTx } from './db.js';

const SECRET = process.env.JWT_SECRET ?? 'dev-secret-please-change-32-chars-xx';

/** Issue a JWT after upserting a user row keyed by privy_id. */
export async function loginPrivy(opts: {
  privyId: string;
  walletAddress?: string;
  email?: string;
}): Promise<{ token: string; user: { id: string; tier: Tier; quotaRemaining: number } }> {
  const emailHash = opts.email
    ? createHash('sha256').update(opts.email.toLowerCase()).digest('hex')
    : null;
  const wallet = opts.walletAddress?.toLowerCase() ?? null;

  // Upsert keyed by privy_id; backfill wallet/email if missing.
  const r = await pool.query<{ id: string; tier: Tier; quota_remaining: number }>(
    `insert into webmcp.users (privy_id, wallet_address, email_hash)
     values ($1, $2, $3)
     on conflict (privy_id) do update
       set wallet_address = coalesce(webmcp.users.wallet_address, excluded.wallet_address),
           email_hash     = coalesce(webmcp.users.email_hash,     excluded.email_hash),
           updated_at     = now()
     returning id, tier, quota_remaining`,
    [opts.privyId, wallet, emailHash],
  );
  const row = r.rows[0]!;
  // v0.2.6 — all features free. JWT advertises -1 (unlimited) regardless of
  // the row's stale `quota_remaining` column (preserved only for analytics).
  const token = issueJWT(SECRET, {
    userId: row.id,
    tier: row.tier,
    quotaRemaining: -1,
  });
  return {
    token,
    user: { id: row.id, tier: row.tier, quotaRemaining: -1 },
  };
}

/** Hono middleware. On success, sets c.var.jwt = JWTPayload. */
export const requireAuth: MiddlewareHandler<{ Variables: { jwt: JWTPayload } }> = async (c, next) => {
  const h = c.req.header('authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) throw new WebMCPError('NOT_AUTHENTICATED', 'Missing Bearer token');
  const payload = verifyJWT(SECRET, m[1]!);
  c.set('jwt', payload);
  await next();
};

/**
 * Generation quota — v0.2.6 unlimited tier.
 *
 * Records the generation event in `mcp_generations` for analytics, but no longer
 * decrements any per-user counter and never throws QUOTA_EXHAUSTED. All features
 * are free; the `quota_remaining` column is preserved for back-compat but ignored.
 *
 * Returns `-1` (the documented sentinel for "unlimited") so callers + the JWT
 * `quotaRemaining` field stay shape-compatible with v0.2.
 */
export async function consumeQuota(userId: string, surface: Surface): Promise<number> {
  return withTx(async (cx) => {
    await cx.query(
      'insert into webmcp.mcp_generations (user_id, surface) values ($1, $2)',
      [userId, surface],
    );
    return -1;
  });
}

/** Verify Privy access token. Calls Privy API; falls back to dev-mode stub when secret missing. */
export async function verifyPrivyToken(
  token: string,
): Promise<{ privyId: string; walletAddress?: string; email?: string }> {
  const appId = process.env.PRIVY_APP_ID;
  const appSecret = process.env.PRIVY_APP_SECRET;
  if (!appId || !appSecret) {
    // Local dev shortcut — tokens of shape "dev:<privyId>:<addr|email>" pass.
    if (token.startsWith('dev:')) {
      const [, id, hint] = token.split(':');
      if (!id) throw new WebMCPError('NOT_AUTHENTICATED', 'Bad dev token');
      return {
        privyId: id,
        ...(hint?.startsWith('0x') ? { walletAddress: hint } : hint ? { email: hint } : {}),
      };
    }
    throw new WebMCPError('NOT_AUTHENTICATED', 'PRIVY_APP_ID/SECRET not set; use dev:<id>:<wallet|email>');
  }
  // Real Privy verification
  const auth = Buffer.from(`${appId}:${appSecret}`).toString('base64');
  const res = await fetch('https://auth.privy.io/api/v1/users/me', {
    headers: { authorization: `Bearer ${token}`, 'privy-app-id': appId, 'privy-client': 'web3-webmcp' },
  });
  if (!res.ok) throw new WebMCPError('NOT_AUTHENTICATED', `Privy rejected token (${res.status})`);
  const u = (await res.json()) as {
    id: string;
    linked_accounts?: Array<{ type: string; address?: string; email?: string }>;
  };
  const wallet = u.linked_accounts?.find((a) => a.type === 'wallet')?.address?.toLowerCase();
  const email = u.linked_accounts?.find((a) => a.type === 'email')?.email;
  void auth;
  return {
    privyId: u.id,
    ...(wallet ? { walletAddress: wallet } : {}),
    ...(email ? { email } : {}),
  };
}

export function rememberJwtSecret(): string {
  return SECRET;
}
