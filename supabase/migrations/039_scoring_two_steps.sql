-- Scoring in two steps (SCORING_VERSION 13): the model first reads each posting
-- on its own, and the facts it reads are kept per job, so changing your
-- preferences re-checks them without reading every posting again.
ALTER TABLE jobs ADD COLUMN facts JSONB;
ALTER TABLE jobs ADD COLUMN facts_version INT NOT NULL DEFAULT 0;

-- New AI Scoring Preferences. Every default leaves today's ratings as they are:
-- an empty list, "not stated" and NULL switch their rule off.
ALTER TABLE preferences ADD COLUMN lacking_skills TEXT NOT NULL DEFAULT '';
ALTER TABLE preferences ADD COLUMN highest_degree TEXT
  CHECK (highest_degree IN ('none', 'ausbildung', 'bachelor', 'master'));
ALTER TABLE preferences ADD COLUMN relevant_experience_years NUMERIC(4, 1);
ALTER TABLE preferences ADD COLUMN remote_country TEXT
  CHECK (remote_country IN ('DE', 'AT', 'CH'));

-- One switch for hybrid and on-site becomes two, both taken from the old one.
ALTER TABLE preferences ADD COLUMN hybrid_ok BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE preferences ADD COLUMN onsite_ok BOOLEAN NOT NULL DEFAULT true;
UPDATE preferences SET hybrid_ok = office_ok, onsite_ok = office_ok;
ALTER TABLE preferences DROP COLUMN office_ok;
