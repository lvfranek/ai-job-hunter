-- Two AI Scoring Preferences fields go:
-- - "Don't have" (lacking_skills): anything not under Strong or Basics counts
--   as not there, so a separate list is no longer needed.
-- - Total years of work experience (experience_years): a posting's required
--   years mean experience in its field, so only the years in the work you're
--   looking for are compared. Where those weren't given, the total is kept
--   as the starting value, so existing ratings don't change by surprise.
UPDATE preferences
SET relevant_experience_years = experience_years
WHERE relevant_experience_years IS NULL;

ALTER TABLE preferences DROP COLUMN lacking_skills;
ALTER TABLE preferences DROP COLUMN experience_years;
