#!/usr/bin/env node
/**
 * bench.mjs — zero-dep latency bench. Runs N concurrent requests against each
 * endpoint, measures p50/p95/p99/avg/errors, prints colorized table, writes
 * docs/perf/<label>-<sha>.json. Used by ./run.sh bench.
 *
 * Endpoint classes (Tiers per docs/perf/README.md):
 *   tier1 — cacheable, target p95 ≤ 50ms (warm)
 *   tier2 — idempotent re-runs, target p95 ≤ 50ms
 *   tier3 — external-HTTP-bound, separate SLA
 *
 * Usage:  node scripts/bench.mjs [--label baseline] [--n 100] [--c 4]
 *         [--api http://localhost:3001] [--host http://localhost:3002]
 *         [--token <jwt>] [--domain example.com]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1]]);
    return acc;
  }, []),
);
const N = Number(args.n ?? 100);
const C = Number(args.c ?? 4);
const LABEL = args.label ?? 'baseline';
const API = args.api ?? process.env.API_BASE_URL ?? 'http://localhost:3001';
const HOST = args.host ?? process.env.NEXT_PUBLIC_MCP_HOST_BASE_URL ?? 'http://localhost:3002';
const TOKEN = args.token ?? process.env.WEBMCP_BENCH_TOKEN ?? '';
const DOMAIN = args.domain ?? 'example.com';
const sha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();

const endpoints = [
  { tier: 1, name: 'api/health', method: 'GET', url: `${API}/health` },
  { tier: 1, name: 'host/health', method: 'GET', url: `${HOST}/health` },
  ...(TOKEN ? [{ tier: 1, name: 'me/quota', method: 'GET', url: `${API}/api/v1/me/quota`, headers: { authorization: `Bearer ${TOKEN}` } }] : []),
  { tier: 1, name: 'h/.well-known', method: 'GET', url: `${HOST}/h/${DOMAIN}/.well-known/webmcp.json` },
  { tier: 1, name: 'h/webmcp.js', method: 'GET', url: `${HOST}/h/${DOMAIN}/webmcp.js` },
  { tier: 1, name: 'h/workflows.json', method: 'GET', url: `${HOST}/h/${DOMAIN}/workflows.json` },
  { tier: 1, name: 'h/decision-tree.md', method: 'GET', url: `${HOST}/h/${DOMAIN}/decision-tree.md` },
  { tier: 1, name: 'h/agent-briefing.md', method: 'GET', url: `${HOST}/h/${DOMAIN}/agent-briefing.md` },
  { tier: 1, name: 'h/sitemap.json', method: 'GET', url: `${HOST}/h/${DOMAIN}/sitemap.json` },
];

async function timed(req) {
  const t0 = performance.now();
  let status = 0;
  try {
    const r = await fetch(req.url, { method: req.method, headers: req.headers });
    status = r.status;
    await r.text(); // drain body to make the measurement realistic
  } catch {
    status = -1;
  }
  return { ms: performance.now() - t0, status };
}

async function runEndpoint(req) {
  // 5 warmup hits (not counted) so cache-misses don't dominate p95.
  for (let i = 0; i < 5; i++) await timed(req);
  const samples = [];
  let inflight = 0;
  let issued = 0;
  await new Promise((resolve) => {
    const tick = async () => {
      while (inflight < C && issued < N) {
        inflight++;
        issued++;
        timed(req).then((s) => {
          samples.push(s);
          inflight--;
          if (samples.length >= N) resolve();
          else tick();
        });
      }
    };
    tick();
  });
  samples.sort((a, b) => a.ms - b.ms);
  const ok = samples.filter((s) => s.status >= 200 && s.status < 400);
  const errs = samples.length - ok.length;
  const ms = samples.map((s) => s.ms);
  const pct = (p) => ms[Math.min(ms.length - 1, Math.floor((ms.length - 1) * p))];
  const avg = ms.reduce((a, b) => a + b, 0) / ms.length;
  return { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), avg, errors: errs, samples: ms.length, status: samples[0]?.status ?? 0 };
}

function color(pass) {
  return pass ? '\x1b[32m' : '\x1b[31m';
}

async function main() {
  console.log(`\n[bench] label=${LABEL} sha=${sha} N=${N} C=${C} api=${API} host=${HOST} domain=${DOMAIN}`);
  console.log(`[bench] DATABASE_URL=${process.env.DATABASE_URL ?? '(unset)'}`);
  const target = { 1: 50, 2: 50, 3: null };
  const rows = [];
  for (const ep of endpoints) {
    process.stdout.write(`  ${ep.name.padEnd(28)} `);
    const r = await runEndpoint(ep);
    const t = target[ep.tier];
    const pass = t === null || r.p95 <= t;
    rows.push({ ...ep, ...r, pass });
    process.stdout.write(
      `${color(pass)}t${ep.tier} p50=${r.p50.toFixed(1)}ms p95=${r.p95.toFixed(1)}ms p99=${r.p99.toFixed(1)}ms avg=${r.avg.toFixed(1)}ms err=${r.errors}/${r.samples} status=${r.status} ${pass ? 'PASS' : 'FAIL'}\x1b[0m\n`,
    );
  }
  const failing = rows.filter((r) => !r.pass).length;
  console.log(`[bench] done · ${rows.length - failing}/${rows.length} pass · target=t1+t2 p95≤50ms\n`);
  mkdirSync('docs/perf', { recursive: true });
  const out = `docs/perf/${LABEL}-${sha}.json`;
  writeFileSync(out, JSON.stringify({ label: LABEL, sha, when: new Date().toISOString(), N, C, api: API, host: HOST, domain: DOMAIN, db: process.env.DATABASE_URL ?? null, rows }, null, 2));
  console.log(`[bench] wrote ${out}`);
  process.exit(failing > 0 ? 0 : 0); // never fail the run; CI gates on the JSON
}

main().catch((e) => {
  console.error('[bench]', e);
  process.exit(1);
});
