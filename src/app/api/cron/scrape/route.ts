import { NextRequest, NextResponse } from "next/server";
import { listProfiles } from "@/lib/job-profiles-server";
import { getSupabaseServerClient, CURRENT_USER_ID } from "@/lib/supabase";
import { isValidCronToken } from "@/lib/auth";
import { MAX_AGE_DAYS } from "@/lib/automation";
import { dedupeKeywords } from "@/lib/keyword-library";
import { KEYWORD_SLOTS } from "@/lib/keyword-stats";
import { runScrapePipeline, failStaleScrapeRuns } from "@/lib/pipeline/run-scrape";
import {
  failStaleScoreRuns,
  getJobsNeedingScoring,
  RUN_TIME_BUDGET_MS,
  runScorePipeline,
} from "@/lib/pipeline/run-score";
import { notifyNewJobs } from "@/lib/notify";
import { isReadyForScoring } from "@/lib/preferences";
import type { Settings } from "@/lib/types";

// A scrape fans out to one Apify run per board × keyword (up to 25) and this
// endpoint awaits the whole scrape + score + notify chain, so give it headroom.
export const maxDuration = 300;

/** Scores what a profile has unscored or outdated, until stopAt. Returns how many it scored. */
async function scoreProfile(
  supabase: ReturnType<typeof getSupabaseServerClient>,
  profileId: string,
  stopAt: number,
): Promise<number> {
  const { jobs, preferences } = await getJobsNeedingScoring(supabase, profileId);
  // No skills or CV yet: every posting would be judged against nothing.
  if (!preferences || !isReadyForScoring(preferences) || jobs.length === 0) return 0;
  const { data: scoreRun, error } = await supabase
    .from("score_runs")
    .insert({
      user_id: CURRENT_USER_ID,
      profile_id: profileId,
      status: "running",
      total: jobs.length,
    })
    .select()
    .single();
  if (error) throw error;
  return (await runScorePipeline(scoreRun.id, jobs, preferences, { stopAt })).scored;
}

// For external schedulers (cron, n8n, Zapier, ...) — unlike POST /api/scrape (fire-and-forget,
// for the UI button), this awaits the full scrape + score + notify pipeline before responding,
// since the caller needs to know the outcome.
// One call covers one job profile: ?profile=<name or id>, or the first one without it.
//
// A day's worth of keywords doesn't fit into one call, so the daily automation
// takes the steps one by one, and sends no webhook:
//   ?step=scrape  body { keywords?, maxAgeDays? } — for this run only, never saved
//   ?step=score   answers { jobsScored, remaining }; call again until nothing remains
export async function POST(request: NextRequest) {
  if (!isValidCronToken(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Scoring stops in time for the cap; jobs it leaves are scored next time.
  const stopAt = Date.now() + RUN_TIME_BUDGET_MS;

  const supabase = getSupabaseServerClient();

  await failStaleScrapeRuns(supabase);

  const wanted = request.nextUrl.searchParams.get("profile")?.trim().toLowerCase();
  const profiles = await listProfiles();
  const profile = wanted
    ? profiles.find((p) => p.id === wanted || p.name.toLowerCase() === wanted)
    : profiles[0];
  if (!profile) return NextResponse.json({ error: "Unknown job profile" }, { status: 404 });
  const profileId = profile.id;

  const step = request.nextUrl.searchParams.get("step");
  if (step && step !== "scrape" && step !== "score") {
    return NextResponse.json({ error: "Unknown step" }, { status: 400 });
  }
  if (step === "score") {
    try {
      await failStaleScoreRuns(supabase);
      const jobsScored = await scoreProfile(supabase, profileId, stopAt);
      const { jobs } = await getJobsNeedingScoring(supabase, profileId);
      return NextResponse.json({ profile: profile.name, jobsScored, remaining: jobs.length });
    } catch (error) {
      return NextResponse.json({ error: `Scoring failed: ${String(error)}` }, { status: 500 });
    }
  }

  const { data: settings } = await supabase
    .from("settings")
    .select("*")
    .eq("profile_id", profileId)
    .single();

  if (settings && step === "scrape") {
    const body = (await request.json().catch(() => null)) as {
      keywords?: unknown;
      maxAgeDays?: unknown;
    } | null;
    const keywords = dedupeKeywords(body?.keywords, KEYWORD_SLOTS);
    if (keywords.length) settings.scraper_search_keywords = keywords;
    const age = Number(body?.maxAgeDays);
    if (Number.isInteger(age) && age >= 1 && age <= MAX_AGE_DAYS) {
      settings.scraper_max_posting_age_days = age;
    }
  }

  if (!settings || !settings.scraper_search_keywords?.length) {
    return NextResponse.json({ error: "Add search keywords in Settings first" }, { status: 400 });
  }

  const { data: runData, error: runError } = await supabase
    .from("scrape_runs")
    .insert({ user_id: CURRENT_USER_ID, profile_id: profileId, status: "running" })
    .select()
    .single();

  if (runError) {
    return NextResponse.json({ error: String(runError) }, { status: 500 });
  }

  let scraped = 0;
  let stored = 0;
  try {
    const result = await runScrapePipeline(runData.id, settings as Settings);
    scraped = result.scraped;
    stored = result.stored;
  } catch (error) {
    return NextResponse.json({ error: `Scrape failed: ${String(error)}` }, { status: 500 });
  }

  if (step === "scrape") {
    return NextResponse.json({
      profile: profile.name,
      runId: runData.id,
      jobsFound: scraped,
      jobsStored: stored,
    });
  }

  // A scoring failure (e.g. missing preferences, AI provider hiccup) shouldn't hide
  // an otherwise-successful scrape result — log it and report jobsScored: 0.
  let jobsScored = 0;
  try {
    jobsScored = await scoreProfile(supabase, profileId, stopAt);
  } catch (error) {
    console.error("Cron score step failed:", error);
  }

  const notified = await notifyNewJobs(profileId);

  return NextResponse.json({
    profile: profile.name,
    runId: runData.id,
    jobsFound: scraped,
    jobsStored: stored,
    jobsScored,
    notified,
  });
}
