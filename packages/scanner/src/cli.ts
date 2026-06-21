#!/usr/bin/env node
import { scan } from './index.js';

const url = process.argv[2];
if (!url) {
  console.error('Usage: npm run scan -- <url>');
  process.exit(1);
}
const r = await scan(url);
console.log(JSON.stringify(r, null, 2));
const detected = r.primitives.filter((p) => p.detected).length;
console.error(
  `\n→ ${detected}/${r.primitives.length} primitives detected · adapter=${r.walletAdapter} · chains=${r.chains.join(',') || 'none'} · ${r.durationMs}ms`,
);
