import { NextRequest, NextResponse } from "next/server";
import { cleanProfileName, MAX_PROFILE_NAME } from "@/lib/job-profiles";
import { listProfiles } from "@/lib/job-profiles-server";
import { APPLIED_STATUSES, MANUAL_PLATFORM } from "@/lib/mock-data";
import { CURRENT_USER_ID, getSupabaseServerClient } from "@/lib/supabase";

export async function PATCH(request: NextRequest, ctx: RouteContext<"/api/job-profiles/[id]">) {
  const { id } = await ctx.params;
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  const name = cleanProfileName(body?.name);
  if (!name) {
    return NextResponse.json(
      { error: `Enter a name with up to ${MAX_PROFILE_NAME} characters` },
      { status: 400 },
    );
  }
  const { data, error } = await getSupabaseServerClient()
    .from("job_profiles")
    .update({ name })
    .eq("id", id)
    .eq("user_id", CURRENT_USER_ID)
    .select("id, name")
    .maybeSingle();
  if (error) {
    const taken = error.code === "23505";
    return NextResponse.json(
      { error: taken ? "A profile with this name already exists" : error.message },
      { status: taken ? 409 : 500 },
    );
  }
  if (!data) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
  return NextResponse.json(data);
}

// Deletes a profile with its settings, jobs and statistics (ON DELETE CASCADE).
// Refused while applications belong to it: those must never disappear this way.
export async function DELETE(_request: NextRequest, ctx: RouteContext<"/api/job-profiles/[id]">) {
  const { id } = await ctx.params;
  const supabase = getSupabaseServerClient();
  try {
    const profiles = await listProfiles();
    if (!profiles.some((p) => p.id === id)) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }
    if (profiles.length === 1) {
      return NextResponse.json({ error: "The last profile can't be deleted" }, { status: 400 });
    }
    const { count, error: countError } = await supabase
      .from("jobs")
      .select("id", { count: "exact", head: true })
      .eq("profile_id", id)
      .or(`platform.eq.${MANUAL_PLATFORM},status.in.(${APPLIED_STATUSES.join(",")})`);
    if (countError) throw new Error(countError.message);
    if (count === null || count > 0) {
      return NextResponse.json(
        { error: `This profile has ${count ?? "some"} applications, so it can't be deleted` },
        { status: 409 },
      );
    }
    const { error } = await supabase
      .from("job_profiles")
      .delete()
      .eq("id", id)
      .eq("user_id", CURRENT_USER_ID);
    if (error) throw new Error(error.message);
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
