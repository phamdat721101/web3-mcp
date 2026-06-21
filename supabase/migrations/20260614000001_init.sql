-- web3-webmcp · 0001 init
-- All objects live in the dedicated `webmcp` schema to avoid collision with
-- existing tables on shared Postgres (e.g. Supabase projects with mixed tenants).
-- Fully idempotent. gen_random_uuid() is built-in since PG 13.

create schema if not exists webmcp;

do $$ begin create type webmcp.tier_t as enum ('free', 'pro', 'team', 'enterprise'); exception when duplicate_object then null; end $$;
do $$ begin create type webmcp.surface_t as enum ('portal', 'sdk', 'cli', 'skill'); exception when duplicate_object then null; end $$;
do $$ begin create type webmcp.sub_status_t as enum ('active', 'past_due', 'cancelled'); exception when duplicate_object then null; end $$;
do $$ begin create type webmcp.mcp_status_t as enum ('active', 'archived'); exception when duplicate_object then null; end $$;

create table if not exists webmcp.users (
  id              uuid primary key default gen_random_uuid(),
  privy_id        text unique,
  wallet_address  text unique,
  email_hash      text unique,
  tier            webmcp.tier_t not null default 'free',
  quota_remaining int            not null default 3,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists users_wallet_idx on webmcp.users (wallet_address);

create table if not exists webmcp.mcp_servers (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references webmcp.users(id) on delete cascade,
  slug          text unique not null,
  name          text not null,
  description   text not null default '',
  manifest      jsonb not null,
  status        webmcp.mcp_status_t not null default 'active',
  paid_per_call numeric(20,8) default 0,
  created_at    timestamptz not null default now()
);
create index if not exists mcp_servers_user_idx on webmcp.mcp_servers (user_id);
create index if not exists mcp_servers_slug_idx on webmcp.mcp_servers (slug);

create table if not exists webmcp.mcp_calls (
  id          bigserial primary key,
  mcp_id      uuid not null references webmcp.mcp_servers(id) on delete cascade,
  ts          timestamptz not null default now(),
  tool_name   text not null,
  ok          boolean not null,
  latency_ms  int not null,
  paid_amount numeric(20,8) default 0
);
create index if not exists mcp_calls_mcp_idx on webmcp.mcp_calls (mcp_id, ts desc);

create table if not exists webmcp.mcp_generations (
  id          bigserial primary key,
  user_id     uuid not null references webmcp.users(id) on delete cascade,
  mcp_id      uuid references webmcp.mcp_servers(id) on delete set null,
  surface     webmcp.surface_t not null,
  generated_at timestamptz not null default now()
);
create index if not exists mcp_gen_user_idx on webmcp.mcp_generations (user_id, generated_at desc);

create table if not exists webmcp.subscriptions (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references webmcp.users(id) on delete cascade,
  status        webmcp.sub_status_t not null default 'active',
  tier          webmcp.tier_t not null,
  tx_hash       text not null unique,
  amount_usdc   numeric(20,8) not null,
  period_start  timestamptz not null default now(),
  period_end    timestamptz not null,
  created_at    timestamptz not null default now()
);
create index if not exists sub_user_status_idx on webmcp.subscriptions (user_id, status);
create index if not exists sub_period_end_idx on webmcp.subscriptions (period_end) where status = 'active';

-- Atomic check-and-decrement for free-tier quota.
create or replace function webmcp.consume_free_quota(p_user_id uuid)
returns int language plpgsql as $$
declare
  v_tier  webmcp.tier_t;
  v_left  int;
begin
  select tier, quota_remaining
    into v_tier, v_left
    from webmcp.users
    where id = p_user_id
    for update;

  if not found then
    raise exception 'USER_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_tier <> 'free' then
    return -1;
  end if;

  if v_left <= 0 then
    raise exception 'QUOTA_EXHAUSTED' using errcode = 'P0001';
  end if;

  update webmcp.users
     set quota_remaining = quota_remaining - 1,
         updated_at      = now()
   where id = p_user_id;

  return v_left - 1;
end;
$$;

create or replace function webmcp.expire_past_due_subscriptions()
returns int language plpgsql as $$
declare
  v_n int;
begin
  with expired as (
    update webmcp.subscriptions
       set status = 'past_due'
     where status = 'active' and period_end < now()
     returning user_id
  )
  update webmcp.users u
     set tier = 'free'
   from expired e
   where u.id = e.user_id and u.tier <> 'free';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
