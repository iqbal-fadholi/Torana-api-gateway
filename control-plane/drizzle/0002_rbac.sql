CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  privileges JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (team_id, actor_id)
);

INSERT INTO teams (id, name, privileges)
VALUES (
  'team_platform_admin',
  'Platform Admin',
  '["MANAGE_APIS","MANAGE_POLICIES","MANAGE_SECURITY","MANAGE_PLANS","VIEW_ANALYTICS"]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO team_members (id, team_id, actor_id)
VALUES ('tm_admin', 'team_platform_admin', 'admin')
ON CONFLICT (team_id, actor_id) DO NOTHING;
