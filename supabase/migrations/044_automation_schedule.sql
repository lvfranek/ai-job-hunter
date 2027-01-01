-- The clock of the daily automation: every 5 minutes the database checks whether
-- a run is due, and only then calls the app. Switched off = no calls at all.
--
-- Needs two secrets, added once by hand (never commit them):
--   SELECT vault.create_secret('https://<your app>', 'automation_app_url');
--   SELECT vault.create_secret('<CRON_SECRET>', 'automation_cron_secret');
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE OR REPLACE FUNCTION public.automation_tick() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  local_now TIMESTAMP := now() AT TIME ZONE 'Europe/Berlin';
  starts TIMESTAMP;
  app_url TEXT;
  secret TEXT;
BEGIN
  SELECT local_now::date + s.run_time::time INTO starts
  FROM public.automation_settings s WHERE s.user_id = 'user_1' AND s.enabled;
  IF starts IS NULL THEN RETURN; END IF;
  IF starts > local_now THEN starts := starts - INTERVAL '1 day'; END IF;
  -- Same three hours as RUN_WINDOW_MINUTES in src/lib/automation.ts.
  IF local_now - starts >= INTERVAL '3 hours' THEN RETURN; END IF;
  IF EXISTS (
    SELECT 1 FROM public.automation_runs r
    WHERE r.user_id = 'user_1' AND r.run_date = starts::date AND r.status <> 'running'
  ) THEN RETURN; END IF;

  SELECT decrypted_secret INTO app_url FROM vault.decrypted_secrets WHERE name = 'automation_app_url';
  SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name = 'automation_cron_secret';
  IF app_url IS NULL OR secret IS NULL THEN RETURN; END IF;

  PERFORM net.http_post(
    url := rtrim(app_url, '/') || '/api/cron/automation',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 295000
  );
END $$;

-- Functions in "public" are reachable through the API; this one is for the clock only.
REVOKE ALL ON FUNCTION public.automation_tick() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('automation-tick', '*/5 * * * *', 'SELECT public.automation_tick()');
