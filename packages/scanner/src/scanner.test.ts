import { describe, expect, it } from 'vitest';
import { scan } from './index.js';

describe('scanner', () => {
  it('returns 0 detections for an empty/unreachable URL', async () => {
    const r = await scan('https://does-not-exist-12345.localhost.invalid/');
    expect(r.primitives.every((p) => !p.detected)).toBe(true);
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('shape contract holds (matches DetectionResult)', async () => {
    const r = await scan('https://does-not-exist-12345.localhost.invalid/');
    expect(r).toMatchObject({
      url: expect.any(String),
      scannedAt: expect.any(String),
      primitives: expect.any(Array),
      chains: expect.any(Array),
      durationMs: expect.any(Number),
    });
    expect(r.primitives.length).toBeGreaterThanOrEqual(15);
  });

  it('v0.2.5 — exposes domFeatures + webMCPCalls fields (additive, never throws)', async () => {
    const r = await scan('https://does-not-exist-12345.localhost.invalid/');
    expect(r.domFeatures).toBeDefined();
    expect(typeof r.domFeatures).toBe('object');
    expect(r.domFeatures).toHaveProperty('title');
    expect(r.domFeatures).toHaveProperty('semanticElements');
    expect(r.webMCPCalls).toBeDefined();
    expect(Array.isArray(r.webMCPCalls)).toBe(true);
  });
});
