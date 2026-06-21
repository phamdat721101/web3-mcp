import { afterEach, describe, expect, it } from 'vitest';
import {
  WebMCPError,
  canonicalManifest,
  formatDnsTxt,
  generateKeypair,
  getLlmProvider,
  parseDnsTxtPubkey,
  signManifest,
  verifyManifest,
  wrapHonest,
} from './index.js';

describe('honesty.wrapHonest', () => {
  it('ok status when producer succeeds', async () => {
    const env = await wrapHonest(async () => ({ x: 1 }));
    expect(env.status).toBe('ok');
    expect(env.confidence).toBe(1);
    expect(env.value).toEqual({ x: 1 });
  });

  it('error status with WebMCPError code in proof', async () => {
    const env = await wrapHonest(async () => {
      throw new WebMCPError('VALIDATION_FAILED', 'bad input');
    });
    expect(env.status).toBe('error');
    expect(env.confidence).toBe(0);
    expect(env.error_proof?.code).toBe('VALIDATION_FAILED');
    expect(env.error_proof?.detail).toBe('bad input');
  });

  it('error status with INTERNAL code on unknown throw', async () => {
    const env = await wrapHonest(async () => {
      throw new Error('boom');
    });
    expect(env.error_proof?.code).toBe('INTERNAL');
  });

  it('honors custom confidence on success', async () => {
    const env = await wrapHonest(async () => 'v', { confidence: 0.7 });
    expect(env.confidence).toBe(0.7);
  });
});

describe('signing.ed25519', () => {
  const fixtureManifest = {
    name: 'test-mcp',
    version: '0.1.0',
    description: '',
    tools: [{ name: 't', description: '', inputSchema: { type: 'object' }, serverCompatible: true }],
  };

  it('sign + verify roundtrip succeeds', () => {
    const kp = generateKeypair();
    const sig = signManifest(fixtureManifest, kp.privateKeyPem);
    expect(verifyManifest(fixtureManifest, sig, kp.publicKeyHex)).toBe(true);
  });

  it('verify fails on tampered manifest', () => {
    const kp = generateKeypair();
    const sig = signManifest(fixtureManifest, kp.privateKeyPem);
    const tampered = { ...fixtureManifest, name: 'evil' };
    expect(verifyManifest(tampered, sig, kp.publicKeyHex)).toBe(false);
  });

  it('canonicalManifest strips an existing signature field', () => {
    const a = canonicalManifest({ ...fixtureManifest, signature: 'aa' });
    const b = canonicalManifest(fixtureManifest);
    expect(a).toBe(b);
  });

  it('formatDnsTxt + parseDnsTxtPubkey roundtrip', () => {
    const kp = generateKeypair();
    const rec = formatDnsTxt('example.com', kp.publicKeyHex);
    const inner = rec.match(/"([^"]+)"/)![1]!;
    expect(parseDnsTxtPubkey(inner)).toBe(kp.publicKeyHex.toLowerCase());
  });

  it('parseDnsTxtPubkey rejects malformed entries', () => {
    expect(parseDnsTxtPubkey('v=other; key=zzz')).toBeNull();
  });
});

describe('llm-provider.getLlmProvider', () => {
  const ORIG = { ...process.env };
  afterEach(() => {
    process.env = { ...ORIG };
  });

  it('returns null when LLM_PROVIDER unset', () => {
    delete process.env.LLM_PROVIDER;
    expect(getLlmProvider()).toBeNull();
  });

  it('throws on unknown provider id', () => {
    process.env.LLM_PROVIDER = 'nope';
    expect(() => getLlmProvider()).toThrow(WebMCPError);
  });

  it('anthropic requires ANTHROPIC_API_KEY', () => {
    process.env.LLM_PROVIDER = 'anthropic';
    delete process.env.ANTHROPIC_API_KEY;
    expect(() => getLlmProvider()).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('returns anthropic provider when key set', () => {
    process.env.LLM_PROVIDER = 'anthropic';
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const p = getLlmProvider();
    expect(p?.id).toBe('anthropic');
  });

  it('returns openai provider when key set', () => {
    process.env.LLM_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = 'sk-test';
    const p = getLlmProvider();
    expect(p?.id).toBe('openai');
  });
});
