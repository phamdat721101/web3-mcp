-- web-mcp v0.3 — multi-page crawler + site-graph synthesizer.
-- Additive only. Rollback = drop these tables; v0.2 path stays intact.

CREATE TABLE IF NOT EXISTS webmcp.crawls (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES webmcp.users(id) ON DELETE CASCADE,
  run_id        text UNIQUE NOT NULL,
  url           text NOT NULL,
  pages_count   int NOT NULL DEFAULT 0,
  errors_count  int NOT NULL DEFAULT 0,
  stats_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  pages_json    jsonb NOT NULL DEFAULT '[]'::jsonb,
  errors_json   jsonb NOT NULL DEFAULT '[]'::jsonb,
  crawled_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webmcp_crawls_user_idx ON webmcp.crawls (user_id, crawled_at DESC);
CREATE INDEX IF NOT EXISTS webmcp_crawls_url_idx  ON webmcp.crawls (url);

-- Site graph (Sprint 2 PRD-A2). Persisted alongside the crawl row so /emit-graph
-- and /download can serve pre-rendered artifacts (Sprint 4 perf).
CREATE TABLE IF NOT EXISTS webmcp.site_graphs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES webmcp.users(id) ON DELETE CASCADE,
  crawl_id        uuid NOT NULL REFERENCES webmcp.crawls(id) ON DELETE CASCADE,
  run_id          text UNIQUE NOT NULL,
  url             text NOT NULL,
  graph_json      jsonb NOT NULL,
  -- Sprint 4 perf: pre-rendered artifacts for Mode B serving without re-render.
  artifacts_json  jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webmcp_site_graphs_user_idx ON webmcp.site_graphs (user_id, created_at DESC);

-- Link mcp_servers to a site_graph so /download knows when to emit 7 vs 4 files.
ALTER TABLE webmcp.mcp_servers
  ADD COLUMN IF NOT EXISTS site_graph_id uuid REFERENCES webmcp.site_graphs(id) ON DELETE SET NULL;

-- Sprint 4 perf: pre-built bundle bytes so /download streams instantly.
ALTER TABLE webmcp.mcp_servers
  ADD COLUMN IF NOT EXISTS bundle_bytes bytea;
