import { NextRequest, NextResponse } from "next/server";
import { sanitizeAutomation } from "@/lib/automation";
import { loadAutomation, missingAutomationTables } from "@/lib/automation-server";
import { CURRENT_USER_ID, getSupabaseServerClient } from "@/lib/supabase";

export async function GET() {
  try {
    return NextResponse.json(await loadAutomation());
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const settings = sanitizeAutomation(await request.json().catch(() => null));
  const { error } = await getSupabaseServerClient()
    .from("automation_settings")
    .upsert({ ...settings, user_id: CURRENT_USER_ID, updated_at: new Date().toISOString() });

  if (missingAutomationTables(error)) {
    return NextResponse.json(
      { error: "Run migration 043_automation.sql in Supabase first" },
      { status: 409 },
    );
  }
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(settings);
}
