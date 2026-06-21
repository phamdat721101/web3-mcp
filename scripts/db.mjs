#!/usr/bin/env node
/**
 * Minimal migration runner. Idempotent. Reads supabase/migrations/*.sql in order.
 * Tracks applied migrations in a `_migrations` table.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dir = resolve(__dirname, '..', 'supabase', 'migrations');
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Set DATABASE_URL (e.g. postgresql://postgres:postgres@localhost:54322/postgres)');
  process.exit(1);
}

const cmd = process.argv[2] ?? 'up';
const isRemote = !!url && !/(?:localhost|127\.0\.0\.1)/.test(url);
const client = new pg.Client({
  connectionString: url,
  ssl: isRemote ? { rejectUnauthorized: false } : false,
});
await client.connect();

await client.query(`create schema if not exists webmcp`);
await client.query(`create table if not exists webmcp._migrations (
  id          text primary key,
  applied_at  timestamptz not null default now()
)`);

if (cmd === 'reset') {
  console.log('Dropping webmcp schema…');
  await client.query('drop schema if exists webmcp cascade; create schema webmcp;');
  await client.query(`create table webmcp._migrations (id text primary key, applied_at timestamptz not null default now())`);
}

const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
for (const f of files) {
  const id = f.replace(/\.sql$/, '');
  const exists = await client.query('select 1 from webmcp._migrations where id=$1', [id]);
  if (exists.rowCount && cmd !== 'reset') {
    console.log(`= already applied: ${id}`);
    continue;
  }
  const sql = readFileSync(join(dir, f), 'utf8');
  console.log(`+ applying ${id}`);
  await client.query('begin');
  try {
    await client.query(sql);
    await client.query('insert into webmcp._migrations (id) values ($1) on conflict do nothing', [id]);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  }
}

await client.end();
console.log('✓ migrations done');
