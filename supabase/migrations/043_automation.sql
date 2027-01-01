-- Daily automation: a script on your own computer scrapes, scores and prepares
-- applications once a day. The app stores when and how much (one row, shared by
-- all job profiles) and shows what the last run did.
BEGIN;

CREATE TABLE IF NOT EXISTS automation_settings (
  user_id TEXT PRIMARY KEY DEFAULT 'user_1',
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  -- Local time of the computer that runs the script.
  run_time TEXT NOT NULL DEFAULT '03:00' CHECK (run_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  -- Job profiles to run; empty = all of them.
  profile_ids UUID[] NOT NULL DEFAULT '{}',
  packs_per_day INT NOT NULL DEFAULT 2 CHECK (packs_per_day BETWEEN 1 AND 4),
  max_age_days INT NOT NULL DEFAULT 3 CHECK (max_age_days BETWEEN 1 AND 30),
  -- Per job profile and day.
  max_applications INT NOT NULL DEFAULT 5 CHECK (max_applications BETWEEN 0 AND 20),
  telegram_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per day.
CREATE TABLE IF NOT EXISTS automation_runs (
  user_id TEXT NOT NULL DEFAULT 'user_1',
  run_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  step TEXT,
  -- { "<profile id>": ["Pack 1", "Pack 2"] } — what the pack rotation reads.
  packs JSONB NOT NULL DEFAULT '{}'::jsonb,
  jobs_stored INT NOT NULL DEFAULT 0,
  jobs_scored INT NOT NULL DEFAULT 0,
  -- [{ "profile": "IT", "title": "…", "company": "…", "work": "remote" }]
  applications JSONB NOT NULL DEFAULT '[]'::jsonb,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, run_date)
);

ALTER TABLE automation_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY automation_settings_user_1 ON automation_settings FOR ALL USING (user_id = 'user_1') WITH CHECK (user_id = 'user_1');
CREATE POLICY automation_runs_user_1 ON automation_runs FOR ALL USING (user_id = 'user_1') WITH CHECK (user_id = 'user_1');

INSERT INTO automation_settings (user_id) VALUES ('user_1') ON CONFLICT DO NOTHING;

COMMIT;

NOTIFY pgrst, 'reload schema';
