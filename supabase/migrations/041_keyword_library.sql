-- Keyword library and keyword packs for the Scraping Settings: every keyword
-- you've collected (searched or not), and named sets of up to five keywords
-- you can switch to in one click. Strength comes from the keyword statistics
-- (job_keywords / scrape_searches), so only the lists themselves are stored.
ALTER TABLE settings ADD COLUMN IF NOT EXISTS keyword_library TEXT[] NOT NULL DEFAULT '{}';
-- [{ "name": "Pack 1", "keywords": ["AI Developer", "KI Entwickler", …] }]
ALTER TABLE settings ADD COLUMN IF NOT EXISTS keyword_packs JSONB NOT NULL DEFAULT '[]'::jsonb;
