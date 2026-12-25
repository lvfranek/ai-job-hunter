import { NextRequest, NextResponse } from "next/server";
import { getActiveProfileId } from "@/lib/job-profiles-server";
import { getSupabaseServerClient, CURRENT_USER_ID } from "@/lib/supabase";

export async function GET() {
  const supabase = getSupabaseServerClient();
  try {
    const profileId = await getActiveProfileId();
    const { data, error } = await supabase
      .from("settings")
      .select("*")
      .eq("profile_id", profileId)
      .single();

    if (error && error.code !== "PGRST116") throw error;

    const defaultSettings = {
      scraper_search_keywords: [],
      scraper_location: "",
      scraper_max_posting_age_days: 30,
      scraper_results_per_scan: 25,
      remote_only: false,
      portal_toggles: {
        indeed: true,
        linkedin: true,
        xing: true,
        stepstone: true,
        arbeitsagentur: true,
      },
      notification_min_chance: "good",
    };

    // Derived, not stored — never expose the webhook URL itself to the client.
    return NextResponse.json({
      ...(data || defaultSettings),
      webhook_configured: Boolean(process.env.NOTIFICATION_WEBHOOK_URL),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : (error as { message?: string })?.message;
    return NextResponse.json({ error: message || String(error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const supabase = getSupabaseServerClient();
  try {
    const profileId = await getActiveProfileId();
    const body = await request.json();
    const { data, error } = await supabase
      .from("settings")
      .upsert(
        { ...body, user_id: CURRENT_USER_ID, profile_id: profileId },
        { onConflict: "profile_id" },
      )
      .select();

    if (error) throw error;

    return NextResponse.json(data[0]);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : (error as { message?: string })?.message;
    return NextResponse.json({ error: message || String(error) }, { status: 500 });
  }
}
