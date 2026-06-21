import { describe, expect, it } from 'vitest';
import { definePrimitive, issueJWT, verifyJWT, WebMCPError } from './index.js';

describe('@webmcp/shared', () => {
  it('definePrimitive validates input and runs execute', async () => {
    const echo = definePrimitive<{ msg: string }, { msg: string }>({
      name: 'demo.echo',
      description: 'echo',
      inputSchema: {
        type: 'object',
        properties: { msg: { type: 'string' } },
        required: ['msg'],
      },
      serverCompatible: true,
      execute: async (a) => ({ msg: a.msg }),
    });

    await expect(echo.invoke({ msg: 'hi' }, { runtime: 'server' })).resolves.toEqual({ msg: 'hi' });
    await expect(
      echo.invoke({} as { msg: string }, { runtime: 'server' }),
    ).rejects.toThrowError(WebMCPError);
  });

  it('definePrimitive blocks browser-only tools in server runtime', async () => {
    const browserOnly = definePrimitive({
      name: 'demo.browserOnly',
      description: '',
      inputSchema: { type: 'object' },
      serverCompatible: false,
      execute: async () => ({}),
    });
    await expect(browserOnly.invoke({}, { runtime: 'server' })).rejects.toMatchObject({
      code: 'BROWSER_ONLY',
    });
  });

  it('JWT round-trips with quota claims', () => {
    const t = issueJWT('s'.repeat(32), { userId: 'u1', tier: 'free', quotaRemaining: 3 });
    const p = verifyJWT('s'.repeat(32), t);
    expect(p.sub).toBe('u1');
    expect(p.tier).toBe('free');
    expect(p.quotaRemaining).toBe(3);
  });

  it('JWT rejects bad signature', () => {
    const t = issueJWT('s'.repeat(32), { userId: 'u1', tier: 'free', quotaRemaining: 3 });
    expect(() => verifyJWT('different-secret-32-chars-xxxxxx', t)).toThrowError(WebMCPError);
  });
});
