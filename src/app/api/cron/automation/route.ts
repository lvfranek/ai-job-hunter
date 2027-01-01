import { NextRequest, NextResponse } from "next/server";
import { activeProfiles } from "@/lib/automation";
import { loadAutomation } from "@/lib/automation-server";
import { isValidCronToken } from "@/lib/auth";

// What the daily script has to do: the settings, and per job profile the
// keyword packs that are up today. Same bearer token as /api/cron/scrape.
export async function GET(request: NextRequest) {
  if (!isValidCronToken(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const { ready, settings, profiles } = await loadAutomation();
    if (!ready) {
      return NextResponse.json(
        { error: "Run migration 043_automation.sql in Supabase first" },
        { status: 409 },
      );
    }
    return NextResponse.json({
      settings,
      profiles: activeProfiles(profiles, settings).map((p) => ({
        id: p.id,
        name: p.name,
        packs: p.packs.slice(0, settings.packs_per_day),
      })),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
