import { NextRequest, NextResponse } from "next/server";
import { cleanProfileName, MAX_PROFILE_NAME } from "@/lib/job-profiles";
import { getActiveProfileId, loadProfiles } from "@/lib/job-profiles-server";
import { CURRENT_USER_ID, getSupabaseServerClient } from "@/lib/supabase";

const errorResponse = (error: unknown) =>
  NextResponse.json(
    { error: error instanceof Error ? error.message : String(error) },
    { status: 500 },
  );

export async function GET() {
  try {
    return NextResponse.json(await loadProfiles());
  } catch (error) {
    return errorResponse(error);
  }
}

// What a new profile takes over from the active one: what is true of the person
// whatever job they look for. Skills, level, years, dealbreakers, keywords and
// the letter's content depend on the kind of job and start empty.
const SHARED_PREFERENCES =
  "spoken_languages, highest_degree, remote_ok, hybrid_ok, onsite_ok, remote_country, work_locations, excluded_employment_types, work_time_models";
const SHARED_SETTINGS =
  "scraper_location, scraper_max_posting_age_days, scraper_results_per_scan, remote_only, portal_toggles, notification_min_chance";
const SHARED_CONTACT = "name, email, phone, location, street_address";

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  const name = cleanProfileName(body?.name);
  if (!name) {
    return NextResponse.json(
      { error: `Enter a name with up to ${MAX_PROFILE_NAME} characters` },
      { status: 400 },
    );
  }

  const supabase = getSupabaseServerClient();
  try {
    const sourceId = await getActiveProfileId();
    const copies = await Promise.all(
      (
        [
          ["preferences", SHARED_PREFERENCES],
          ["settings", SHARED_SETTINGS],
          ["profiles", SHARED_CONTACT],
        ] as const
      ).map(async ([table, columns]) => {
        const { data, error } = await supabase
          .from(table)
          .select(columns)
          .eq("profile_id", sourceId)
          .maybeSingle();
        if (error) throw new Error(error.message);
        return { table, row: data as Record<string, unknown> | null };
      }),
    );

    const { data: created, error } = await supabase
      .from("job_profiles")
      .insert({ user_id: CURRENT_USER_ID, name })
      .select("id, name")
      .single();
    if (error) {
      const taken = error.code === "23505";
      return NextResponse.json(
        { error: taken ? "A profile with this name already exists" : error.message },
        { status: taken ? 409 : 500 },
      );
    }

    for (const { table, row } of copies) {
      if (!row) continue;
      const { error: copyError } = await supabase
        .from(table)
        .insert({ ...row, user_id: CURRENT_USER_ID, profile_id: created.id });
      if (copyError) {
        // Nothing half-made: the rows copied so far go with it.
        await supabase.from("job_profiles").delete().eq("id", created.id);
        throw new Error(copyError.message);
      }
    }
    return NextResponse.json(created);
  } catch (error) {
    return errorResponse(error);
  }
}
