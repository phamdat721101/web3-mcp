-- web3-webmcp · 0002 v0.2 generator (hosted-proxy + revenue ledger)
-- Adds:
--   - hosted_domains: Mode B owner-domain registration table
--   - revenue_ledger: per-paid-call USDC bookkeeping (90/10 split, weekly batch payout)
--   - record_paid_call(): SQL function — one source of truth for the split math
-- Idempotent. All in webmcp.* schema.

do $$ begin create type webmcp.hosted_status_t as enum ('active', 'paused'); exception when duplicate_object then null; end $$;

create table if not exists webmcp.hosted_domains (
  id              uuid primary key default gen_random_uuid(),
  owner_user_id   uuid not null references webmcp.users(id) on delete cascade,
  domain          text unique not null,
  pay_to_address  text not null,
  chain_id        int  not null default 8453,
  manifest        jsonb not null,
  signature       text,
  pubkey          text,
  status          webmcp.hosted_status_t not null default 'active',
  registered_at   timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists hosted_domains_owner_idx on webmcp.hosted_domains (owner_user_id);
create index if not exists hosted_domains_status_idx on webmcp.hosted_domains (status) where status = 'active';

create table if not exists webmcp.revenue_ledger (
  id                   bigserial primary key,
  hosted_domain_id     uuid not null references webmcp.hosted_domains(id) on delete cascade,
  mcp_call_id          bigint references webmcp.mcp_calls(id) on delete set null,
  gross_amount_usdc    numeric(20,8) not null,
  owner_amount_usdc    numeric(20,8) not null,
  platform_amount_usdc numeric(20,8) not null,
  settled_at           timestamptz not null default now(),
  paid_out_at          timestamptz,
  payout_tx_hash       text
);
create index if not exists revenue_unpaid_idx
  on webmcp.revenue_ledger (hosted_domain_id) where paid_out_at is null;

-- Atomic 90/10 split. Single source of truth for the platform-fee math.
-- Returns (owner_amount, platform_amount) so callers can echo into x402 payment intents.
create or replace function webmcp.record_paid_call(
  p_domain     text,
  p_amount     numeric,
  p_mcp_call_id bigint default null
)
returns table (owner_amount numeric, platform_amount numeric)
language plpgsql as $$
declare
  v_dom_id  uuid;
  v_owner   numeric;
  v_plat    numeric;
begin
  select id into v_dom_id from webmcp.hosted_domains where domain = p_domain and status = 'active';
  if v_dom_id is null then
    raise exception 'DOMAIN_NOT_REGISTERED' using errcode = 'P0002';
  end if;
  v_plat  := round(p_amount / 10.0, 8);   -- 10% platform
  v_owner := p_amount - v_plat;            -- 90% owner (no rounding loss)
  insert into webmcp.revenue_ledger
    (hosted_domain_id, mcp_call_id, gross_amount_usdc, owner_amount_usdc, platform_amount_usdc)
    values (v_dom_id, p_mcp_call_id, p_amount, v_owner, v_plat);
  return query select v_owner, v_plat;
end;
$$;
