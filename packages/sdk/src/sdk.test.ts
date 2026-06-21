/**
 * One test file covers: imperative register + declarative parse + all 15 primitives.
 * NO per-primitive test boilerplate — the table-driven approach mirrors the data-driven
 * primitive design.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  WebMCPError,
  allPrimitives,
  getRegisteredPrimitives,
  initWeb3WebMCP,
  registerWeb3Tool,
  resetRegistryForTests,
} from './index.js';
import { createMockAdapter } from './adapters/mock.js';

const adapter = createMockAdapter();

beforeEach(async () => {
  resetRegistryForTests();
  await initWeb3WebMCP({ adapter, skipPolyfill: true });
});

afterEach(() => {
  resetRegistryForTests();
});

describe('SDK · imperative + registry', () => {
  it('registers a primitive and exposes it through getRegisteredPrimitives', () => {
    registerWeb3Tool(allPrimitives[0]!); // wallet.connect
    const reg = getRegisteredPrimitives();
    expect(reg.length).toBe(1);
    expect(reg[0]?.name).toBe('wallet.connect');
  });
});

describe('SDK · 15 primitives — schema + name shape', () => {
  const expected = [
    'wallet.connect',
    'wallet.disconnect',
    'chain.switch',
    'tx.send',
    'tx.signMessage',
    'tx.signTypedData',
    'payment.send',
    'payment.x402',
    'swap.execute',
    'lend.deposit',
    'lend.borrow',
    'lend.repay',
    'nft.buy',
    'nft.list',
    'nft.transfer',
    'bridge.send',
    'dao.vote',
    'stake.deposit',
    'stake.withdraw',
    'reputation.read',
  ];

  it('exports exactly the canonical catalog', () => {
    expect(allPrimitives.map((p) => p.name)).toEqual(expected);
  });

  it.each(allPrimitives)('$name has valid metadata', (p) => {
    expect(p.name).toMatch(/^[a-z]+\.[a-zA-Z0-9]+$/);
    expect(p.description.length).toBeGreaterThan(0);
    expect(p.inputSchema.type).toBe('object');
    expect(typeof p.serverCompatible).toBe('boolean');
  });

  it.each(allPrimitives)('$name rejects empty input when required fields exist', async (p) => {
    if (!p.inputSchema.required?.length) return;
    await expect(p.invoke({} as never, { adapter, runtime: 'browser' })).rejects.toBeInstanceOf(
      WebMCPError,
    );
  });
});

describe('SDK · server-compatibility filter', () => {
  it('only payment.x402 + reputation.read are server-OK', () => {
    const sc = allPrimitives.filter((p) => p.serverCompatible).map((p) => p.name);
    expect(sc.sort()).toEqual(['payment.x402', 'reputation.read']);
  });
});

describe('SDK · happy-path execution against MockAdapter', () => {
  it('wallet.connect returns mock address', async () => {
    const out = await allPrimitives
      .find((p) => p.name === 'wallet.connect')!
      .invoke({}, { adapter, runtime: 'browser' });
    expect(out).toEqual({
      address: '0x0000000000000000000000000000000000000abc',
      chainId: 1,
    });
  });

  it('tx.send returns mock hash', async () => {
    const out = await allPrimitives
      .find((p) => p.name === 'tx.send')!
      .invoke(
        { to: '0x0000000000000000000000000000000000000001' },
        { adapter, runtime: 'browser' },
      );
    expect(out).toEqual({ hash: '0xdeadbeef' });
  });

  it('tx.signMessage returns mock signature', async () => {
    const out = (await allPrimitives
      .find((p) => p.name === 'tx.signMessage')!
      .invoke({ message: 'hello world' }, { adapter, runtime: 'browser' })) as {
      signature: string;
    };
    expect(out.signature).toMatch(/^0xsig-/);
  });
});

describe('SDK · declarative parser (jsdom)', () => {
  it('parses a form into a Primitive with correct schema', async () => {
    // Use happy-dom-style minimal DOM via vitest's optional environment? Inline JSDOM if available.
    const { JSDOM } = (await import('jsdom').catch(() => ({ JSDOM: null }))) as {
      JSDOM: { new (s: string): { window: { document: Document; HTMLFormElement: typeof HTMLFormElement } } } | null;
    };
    if (!JSDOM) return; // CI without jsdom installed: skip — covered in API tests.
    const dom = new JSDOM(`<!doctype html><html><body>
      <form data-tool-name="x.test" data-tool-description="desc">
        <input name="to" data-tool-format="address" required />
        <input name="amount" type="number" required />
        <button type="submit">go</button>
      </form>
    </body></html>`);
    const { parseDeclarativeForms } = await import('./declarative/parser.js');
    const found = parseDeclarativeForms({ doc: dom.window.document, watch: false });
    expect(found.length).toBe(1);
    expect(found[0]!.name).toBe('x.test');
    expect(found[0]!.inputSchema.required).toEqual(['to', 'amount']);
    expect(found[0]!.inputSchema.properties?.to?.format).toBe('address');
    expect(found[0]!.inputSchema.properties?.amount?.type).toBe('number');
  });
});
