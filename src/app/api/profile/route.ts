import { NextRequest, NextResponse } from "next/server";
import { getActiveProfileId } from "@/lib/job-profiles-server";
import { getSupabaseServerClient, CURRENT_USER_ID } from "@/lib/supabase";

export async function GET() {
  const supabase = getSupabaseServerClient();
  try {
    const profileId = await getActiveProfileId();
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("profile_id", profileId)
      .single();

    if (error && error.code !== "PGRST116") throw error;

    return NextResponse.json(data || null);
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const supabase = getSupabaseServerClient();
  try {
    const profileId = await getActiveProfileId();
    const body = await request.json();
    const { data, error } = await supabase
      .from("profiles")
      .upsert(
        { ...body, user_id: CURRENT_USER_ID, profile_id: profileId },
        { onConflict: "profile_id" },
      )
      .select();

    if (error) throw error;
    return NextResponse.json(data[0]);
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
