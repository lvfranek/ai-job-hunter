-- Job profiles: one search per kind of job ("IT", "Performance Marketing").
-- Each has its own keywords, scoring preferences, cover-letter profile, jobs,
-- runs and statistics. API keys (credentials) and the login stay shared.
-- Everything that exists so far moves into the first profile, "IT".
BEGIN;

CREATE TABLE IF NOT EXISTS job_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL DEFAULT 'user_1',
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_job_profiles_user_name ON job_profiles(user_id, lower(name));

ALTER TABLE job_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY job_profiles_select_user_1 ON job_profiles FOR SELECT USING (user_id = 'user_1');
CREATE POLICY job_profiles_insert_user_1 ON job_profiles FOR INSERT WITH CHECK (user_id = 'user_1');
CREATE POLICY job_profiles_update_user_1 ON job_profiles FOR UPDATE USING (user_id = 'user_1') WITH CHECK (user_id = 'user_1');
CREATE POLICY job_profiles_delete_user_1 ON job_profiles FOR DELETE USING (user_id = 'user_1');

INSERT INTO job_profiles (id, name)
VALUES ('00000000-0000-4000-8000-000000000001', 'IT')
ON CONFLICT (id) DO NOTHING;

-- The default fills existing rows, and lets the previous version of the app keep
-- writing (into "IT") until this one is deployed. The app always sets it itself.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'settings', 'preferences', 'profiles', 'jobs', 'job_matches',
    'scrape_runs', 'score_runs', 'job_keywords', 'scrape_searches'
  ]
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD COLUMN profile_id UUID NOT NULL
         DEFAULT ''00000000-0000-4000-8000-000000000001''
         REFERENCES job_profiles(id) ON DELETE CASCADE', t);
    EXECUTE format('CREATE INDEX %I ON %I(profile_id)', 'idx_' || t || '_profile', t);
  END LOOP;

  -- One row per profile now, instead of one per user.
  FOREACH t IN ARRAY ARRAY['settings', 'preferences', 'profiles']
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', t, t || '_user_id_key');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I UNIQUE (profile_id)', t, t || '_profile_id_key');
  END LOOP;
END $$;

COMMIT;

-- Let the API see the new columns right away.
NOTIFY pgrst, 'reload schema';
