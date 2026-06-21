import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { compress } from 'hono/compress';
import { serve } from '@hono/node-server';
import { privateKeyToAccount } from 'viem/accounts';

// Derive treasury from admin PRIVATE_KEY before routes module is loaded.
// routes.ts uses lazy cfg() so it picks this up on every request.
if (process.env.PRIVATE_KEY && !process.env.X402_TREASURY_ADDRESS) {
  try {
    const acct = privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`);
    process.env.X402_TREASURY_ADDRESS = acct.address;
    // eslint-disable-next-line no-console
    console.log(`[api] derived treasury from PRIVATE_KEY: ${acct.address}`);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn('[api] PRIVATE_KEY invalid — treasury not derived:', (e as Error).message);
  }
}

const { routes } = await import('./routes.js');

const app = new Hono();
app.use('/*', cors({ origin: '*', allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'] }));
app.use('/*', compress());
app.route('/', routes);

const port = Number(process.env.API_PORT ?? 3001);
serve({ fetch: app.fetch, port });
// eslint-disable-next-line no-console
console.log(`[api] listening on :${port}`);
