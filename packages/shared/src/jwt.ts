/**
 * Minimal HS256 JWT implementation. Zero deps (Node crypto + Web Crypto fallback).
 * Used by api, cli, portal. Never depend on a separate jwt lib.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { WebMCPError } from './errors.js';
import type { JWTPayload, Tier } from './types.js';

const HEADER = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

function base64url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function fromBase64url(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

export interface IssueOpts {
  userId: string;
  tier: Tier;
  quotaRemaining: number;
  ttlSeconds?: number; // default 7d
}

export function issueJWT(secret: string, opts: IssueOpts): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: JWTPayload = {
    sub: opts.userId,
    tier: opts.tier,
    quotaRemaining: opts.quotaRemaining,
    iat: now,
    exp: now + (opts.ttlSeconds ?? 7 * 24 * 3600),
  };
  const body = base64url(JSON.stringify(payload));
  const signing = `${HEADER}.${body}`;
  const sig = base64url(createHmac('sha256', secret).update(signing).digest());
  return `${signing}.${sig}`;
}

export function verifyJWT(secret: string, token: string): JWTPayload {
  const parts = token.split('.');
  if (parts.length !== 3) throw new WebMCPError('NOT_AUTHENTICATED', 'Malformed token');
  const [h, p, s] = parts as [string, string, string];
  const expected = base64url(createHmac('sha256', secret).update(`${h}.${p}`).digest());
  const expBuf = Buffer.from(expected);
  const sBuf = Buffer.from(s);
  if (expBuf.length !== sBuf.length || !timingSafeEqual(expBuf, sBuf)) {
    throw new WebMCPError('NOT_AUTHENTICATED', 'Invalid signature');
  }
  let payload: JWTPayload;
  try {
    payload = JSON.parse(fromBase64url(p).toString('utf8')) as JWTPayload;
  } catch {
    throw new WebMCPError('NOT_AUTHENTICATED', 'Invalid payload');
  }
  if (payload.exp < Math.floor(Date.now() / 1000)) {
    throw new WebMCPError('NOT_AUTHENTICATED', 'Token expired');
  }
  return payload;
}
