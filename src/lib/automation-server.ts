import {
  DEFAULT_AUTOMATION,
  packQueue,
  sanitizeAutomation,
  type AutomationData,
  type AutomationRun,
  type PackHistory,
} from "@/lib/automation";
import { listProfiles } from "@/lib/job-profiles-server";
import { sanitizePacks } from "@/lib/keyword-library";
import { CURRENT_USER_ID, getSupabaseServerClient } from "@/lib/supabase";

// Enough for the rotation: 30 packs (the maximum) come round within a month.
const HISTORY_RUNS = 60;

export function missingAutomationTables(error: { code?: string } | null): boolean {
  return error?.code === "PGRST205" || error?.code === "42P01";
}

/** Settings, every profile with its packs in rotation order, and the last run. */
export async function loadAutomation(): Promise<AutomationData> {
  const supabase = getSupabaseServerClient();
  const [profiles, settingsRes, runsRes, perProfile] = await Promise.all([
    listProfiles(),
    supabase.from("automation_settings").select("*").eq("user_id", CURRENT_USER_ID).maybeSingle(),
    supabase
      .from("automation_runs")
      .select("*")
      .eq("user_id", CURRENT_USER_ID)
      .order("run_date", { ascending: false })
      .limit(HISTORY_RUNS),
    supabase
      .from("settings")
      .select("profile_id, keyword_packs, scraper_search_keywords, portal_toggles"),
  ]);

  if (missingAutomationTables(settingsRes.error) || missingAutomationTables(runsRes.error)) {
    return { ready: false, settings: DEFAULT_AUTOMATION, profiles: [], lastRun: null };
  }
  const error = settingsRes.error ?? runsRes.error ?? perProfile.error;
  if (error) throw new Error(error.message);

  const runs = (runsRes.data ?? []) as (AutomationRun & PackHistory)[];
  return {
    ready: true,
    settings: sanitizeAutomation(settingsRes.data),
    profiles: profiles.map(({ id, name }) => {
      const row = perProfile.data?.find((s) => s.profile_id === id);
      return {
        id,
        name,
        boards: Object.values(row?.portal_toggles ?? {}).filter(Boolean).length,
        packs: packQueue(
          id,
          sanitizePacks(row?.keyword_packs),
          row?.scraper_search_keywords ?? [],
          runs,
        ),
      };
    }),
    lastRun: runs[0] ?? null,
  };
}
