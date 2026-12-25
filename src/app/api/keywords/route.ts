import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, CURRENT_USER_ID } from "@/lib/supabase";
import { getActiveProfileId } from "@/lib/job-profiles-server";
import {
  dedupeKeywords,
  MAX_LIBRARY,
  sanitizePacks,
  type KeywordLibraryData,
} from "@/lib/keyword-library";

// Keyword library + packs (settings.keyword_library / keyword_packs). Kept out of
// /api/settings so the rest of the settings still save before migration 041.

function missingColumns(error: { code?: string; message?: string } | null): boolean {
  return Boolean(
    error &&
    (error.code === "42703" ||
      error.code === "PGRST204" ||
      /keyword_(library|packs)/.test(error.message ?? "")),
  );
}

export async function GET() {
  const supabase = getSupabaseServerClient();
  const profileId = await getActiveProfileId();
  const { data, error } = await supabase
    .from("settings")
    .select("keyword_library, keyword_packs")
    .eq("profile_id", profileId)
    .maybeSingle();

  if (missingColumns(error)) {
    return NextResponse.json({ ready: false, library: [], packs: [] } satisfies KeywordLibraryData);
  }
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    ready: true,
    library: dedupeKeywords(data?.keyword_library, MAX_LIBRARY),
    packs: sanitizePacks(data?.keyword_packs),
  } satisfies KeywordLibraryData);
}

export async function POST(request: NextRequest) {
  const supabase = getSupabaseServerClient();
  const profileId = await getActiveProfileId();
  const body = (await request.json().catch(() => ({}))) as { library?: unknown; packs?: unknown };
  const library = dedupeKeywords(body.library, MAX_LIBRARY);
  const packs = sanitizePacks(body.packs);

  const { error } = await supabase.from("settings").upsert(
    {
      user_id: CURRENT_USER_ID,
      profile_id: profileId,
      keyword_library: library,
      keyword_packs: packs,
    },
    { onConflict: "profile_id" },
  );

  if (missingColumns(error)) {
    return NextResponse.json(
      { error: "Run migration 041_keyword_library.sql in Supabase first" },
      { status: 409 },
    );
  }
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ready: true, library, packs } satisfies KeywordLibraryData);
}
