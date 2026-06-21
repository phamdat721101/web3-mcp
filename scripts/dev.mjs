#!/usr/bin/env node
/**
 * scripts/dev.mjs — single-process orchestrator for `npm run dev` and `./run.sh`.
 *
 * Owns the entire local lifecycle:
 *   1. boots a self-contained Postgres (via `embedded-postgres`, no Docker, no system install)
 *   2. applies migrations idempotently
 *   3. spawns api(:3001) + mcp-host(:3002) + portal(:3000) with prefixed logs
 *   4. on SIGINT/SIGTERM: kills children + stops postgres cleanly
 */

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const PG_PORT = Number(process.env.PG_PORT ?? 54322);
const PG_USER = 'postgres';
const PG_PASS = 'postgres';
const PG_DB = 'postgres';
const DATA_DIR = resolve(process.cwd(), '.run-data', 'pg');

mkdirSync(resolve(process.cwd(), '.run-data'), { recursive: true });

/** Detect whether DATABASE_URL points to a remote managed Postgres (Supabase, Neon, RDS…).
 *  When remote, we skip the embedded-postgres lifecycle entirely. */
const REMOTE_DB =
  !!process.env.DATABASE_URL &&
  !/(?:localhost|127\.0\.0\.1)/.test(process.env.DATABASE_URL);

if (!REMOTE_DB) {
  process.env.DATABASE_URL = `postgresql://${PG_USER}:${PG_PASS}@localhost:${PG_PORT}/${PG_DB}`;
}

const log = (tag, line) =>
  process.stdout.write(`\x1b[1;36m[${tag}]\x1b[0m ${line.endsWith('\n') ? line : line + '\n'}`);

// --- 1. Postgres (embedded) — only when DB is local ---
const pg = REMOTE_DB
  ? null
  : new EmbeddedPostgres({
      databaseDir: DATA_DIR,
      user: PG_USER,
      password: PG_PASS,
      port: PG_PORT,
      persistent: true,
    });

let pgRunning = false;
async function startPostgres() {
  if (!pg) {
    log('pg', `using remote DATABASE_URL — skipping embedded postgres`);
    return;
  }
  try {
    await pg.initialise();
  } catch (e) {
    if (!String(e).includes('exists')) throw e;
  }
  log('pg', `starting (data=${DATA_DIR})`);
  await pg.start();
  pgRunning = true;
  log('pg', `ready on :${PG_PORT}`);
}

async function stopPostgres() {
  if (!pg || !pgRunning) return;
  pgRunning = false;
  try {
    await pg.stop();
    log('pg', 'stopped');
  } catch (e) {
    log('pg', `stop error: ${String(e).split('\n')[0]}`);
  }
}

// --- 2. Migrations ---
function runMigrations() {
  return new Promise((resolveP, rejectP) => {
    const p = spawn('node', ['scripts/db.mjs', 'up'], { stdio: 'inherit', env: process.env });
    p.on('exit', (code) => (code === 0 ? resolveP() : rejectP(new Error(`migrations failed ${code}`))));
  });
}

// --- 3. Services ---
const services = [
  { name: 'api', cmd: 'npm', args: ['--workspace', 'apps/api', 'run', 'dev'] },
  { name: 'host', cmd: 'npm', args: ['--workspace', 'packages/mcp-host', 'run', 'dev'] },
  { name: 'portal', cmd: 'npm', args: ['--workspace', 'apps/portal', 'run', 'dev'] },
];
const procs = [];

function startServices() {
  for (const s of services) {
    const p = spawn(s.cmd, s.args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    p.stdout.on('data', (d) => log(s.name, d.toString()));
    p.stderr.on('data', (d) => log(s.name, d.toString()));
    p.on('exit', (code) => log(s.name, `exited (${code})`));
    procs.push(p);
  }
  log('dev', 'open http://localhost:3000  ·  api: http://localhost:3001/health');
  log('dev', 'press Ctrl+C to stop');
}

async function shutdown(sig) {
  log('dev', `received ${sig} — shutting down`);
  for (const p of procs) p.kill('SIGINT');
  await new Promise((r) => setTimeout(r, 800));
  for (const p of procs) p.kill('SIGKILL');
  await stopPostgres();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

// --- main ---
try {
  await startPostgres();
  await runMigrations();
  startServices();
} catch (e) {
  log('dev', `fatal: ${e instanceof Error ? e.message : String(e)}`);
  await stopPostgres();
  process.exit(1);
}
