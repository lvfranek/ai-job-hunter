import { cookies } from "next/headers";
import {
  pickActiveProfile,
  PROFILE_COOKIE,
  type JobProfile,
  type JobProfilesResponse,
} from "@/lib/job-profiles";
import { CURRENT_USER_ID, getSupabaseServerClient } from "@/lib/supabase";

/** Every job profile, oldest first. */
export async function listProfiles(): Promise<JobProfile[]> {
  const { data, error } = await getSupabaseServerClient()
    .from("job_profiles")
    .select("id, name")
    .eq("user_id", CURRENT_USER_ID)
    .order("created_at")
    .order("id");
  if (error) {
    const missing = error.code === "PGRST205" || error.code === "42P01";
    throw new Error(
      missing ? "Run migration 042_job_profiles.sql in Supabase first" : error.message,
    );
  }
  if (!data.length) throw new Error("No job profile found — run migration 042_job_profiles.sql");
  return data;
}

/** Every profile, and the one this browser works in. */
export async function loadProfiles(): Promise<JobProfilesResponse> {
  const [profiles, store] = await Promise.all([listProfiles(), cookies()]);
  // Checked against the database, so a cookie of a deleted profile falls back
  // to the first one. listProfiles never returns an empty list.
  const active = pickActiveProfile(profiles, store.get(PROFILE_COOKIE)?.value)!;
  return { profiles, activeId: active.id };
}

export async function getActiveProfileId(): Promise<string> {
  return (await loadProfiles()).activeId;
}
