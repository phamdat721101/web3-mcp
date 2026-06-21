#!/usr/bin/env node
/**
 * scripts/payout.mjs — weekly batch USDC payout for hosted-domain owners.
 *
 * Aggregates webmcp.revenue_ledger rows where paid_out_at IS NULL, groups by
 * hosted_domain (owner.payTo), emits one USDC ERC-20 transfer per owner, then
 * marks the rows paid with the resulting tx_hash inside a transaction.
 *
 * Dry-run by default. Pass --execute to actually send transactions.
 *
 *   npm run db:payout              # dry-run, prints what would happen
 *   npm run db:payout -- --execute # send transactions, mark rows paid
 *
 * Requires: DATABASE_URL + PAYOUT_PRIVATE_KEY (hex, 0x-prefixed) + X402_USDC_ADDRESS + X402_CHAIN_ID.
 * Idempotent: rows already settled stay settled.
 */

import pg from 'pg';
import { createWalletClient, createPublicClient, http, encodeFunctionData, parseUnits } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, mainnet, optimism, arbitrum } from 'viem/chains';

const DRY_RUN = !process.argv.includes('--execute');
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Set DATABASE_URL');
  process.exit(1);
}

const isRemote = !/(?:localhost|127\.0\.0\.1)/.test(url);
const client = new pg.Client({
  connectionString: url,
  ssl: isRemote ? { rejectUnauthorized: false } : false,
});
await client.connect();

const r = await client.query(`
  select
    h.domain,
    h.pay_to_address,
    h.chain_id,
    sum(l.owner_amount_usdc) as owed,
    array_agg(l.id) as ledger_ids
  from webmcp.revenue_ledger l
  join webmcp.hosted_domains h on h.id = l.hosted_domain_id
  where l.paid_out_at is null and l.owner_amount_usdc > 0
  group by h.domain, h.pay_to_address, h.chain_id
  having sum(l.owner_amount_usdc) > 0
`);

if (!r.rowCount) {
  console.log('No outstanding payouts.');
  await client.end();
  process.exit(0);
}

console.log(`\n${DRY_RUN ? '[DRY-RUN]' : '[EXECUTE]'} Outstanding payouts (${r.rowCount} owners):\n`);
for (const row of r.rows) {
  console.log(`  ${row.domain} → ${row.pay_to_address}  ${row.owed} USDC  (${row.ledger_ids.length} calls, chain ${row.chain_id})`);
}
console.log('');

if (DRY_RUN) {
  console.log('Pass --execute to send transactions. No state changed.');
  await client.end();
  process.exit(0);
}

// --- execute path ---
const pk = process.env.PAYOUT_PRIVATE_KEY;
if (!pk || !pk.startsWith('0x')) {
  console.error('Set PAYOUT_PRIVATE_KEY (0x-prefixed hex). Refusing to send.');
  await client.end();
  process.exit(2);
}
const usdc = process.env.X402_USDC_ADDRESS;
if (!usdc) {
  console.error('Set X402_USDC_ADDRESS');
  await client.end();
  process.exit(2);
}
const account = privateKeyToAccount(pk);
const CHAINS = { 1: mainnet, 8453: base, 10: optimism, 42161: arbitrum };
const ERC20_TRANSFER_ABI = [
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
];

let success = 0;
let fail = 0;
for (const row of r.rows) {
  const chain = CHAINS[row.chain_id] ?? base;
  try {
    const wallet = createWalletClient({ account, chain, transport: http() });
    const data = encodeFunctionData({
      abi: ERC20_TRANSFER_ABI,
      functionName: 'transfer',
      args: [row.pay_to_address, parseUnits(String(row.owed), 6)], // USDC has 6 decimals
    });
    const hash = await wallet.sendTransaction({ to: usdc, data, chain });
    // Wait for receipt
    const pub = createPublicClient({ chain, transport: http() });
    await pub.waitForTransactionReceipt({ hash });
    // Mark all ledger rows paid in one transaction
    await client.query('begin');
    await client.query(
      `update webmcp.revenue_ledger set paid_out_at = now(), payout_tx_hash = $1 where id = any($2)`,
      [hash, row.ledger_ids],
    );
    await client.query('commit');
    console.log(`  ✓ ${row.domain}: ${hash}`);
    success += 1;
  } catch (e) {
    await client.query('rollback').catch(() => null);
    console.error(`  ✗ ${row.domain}: ${e instanceof Error ? e.message : String(e)}`);
    fail += 1;
  }
}

console.log(`\nDone. ${success} succeeded, ${fail} failed.`);
await client.end();
process.exit(fail > 0 ? 1 : 0);
