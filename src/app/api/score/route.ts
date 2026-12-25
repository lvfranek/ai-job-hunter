import { NextRequest, NextResponse, after } from "next/server";
import { getActiveProfileId } from "@/lib/job-profiles-server";
import { getSupabaseServerClient, CURRENT_USER_ID } from "@/lib/supabase";
import { isDemoRequest } from "@/lib/auth";
import {
  failStaleScoreRuns,
  getJobsNeedingScoring,
  jobAgeDays,
  markJobsForRescore,
  RUN_TIME_BUDGET_MS,
  runScorePipeline,
} from "@/lib/pipeline/run-score";
import { isReadyForScoring } from "@/lib/preferences";
import { parseScoreOptions, scoreFilterIncludes } from "@/lib/rescore";

// Let the scoring run keep going after the response is sent. On a Node.js server
// this just runs; on serverless, `after` extends the invocation via waitUntil so
// the run isn't frozen mid-flight the moment we respond (which is what left runs
// stuck at one chunk). The run ends itself before this cap (RUN_TIME_BUDGET_MS)
// and the browser starts the next part.
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  // maxDuration counts from here, not from when the run starts.
  const stopAt = Date.now() + RUN_TIME_BUDGET_MS;
  // Belt-and-suspenders: the proxy already rewrites demo traffic to /api/demo.
  if (isDemoRequest(request)) {
    return NextResponse.json({ error: "Not available in demo" }, { status: 403 });
  }

  // Which jobs to cover: new/outdated only or everything, minus the statuses
  // and ages the dashboard dialog said to skip. No body = new/outdated, all of them.
  const options = parseScoreOptions(await request.json().catch(() => null));

  const supabase = getSupabaseServerClient();
  const profileId = await getActiveProfileId();

  // Clear out any zombie run (dead worker) so it can't linger as 'running'.
  await failStaleScoreRuns(supabase);

  let needsScoring: Awaited<ReturnType<typeof getJobsNeedingScoring>>["jobs"];
  let preferences: Awaited<ReturnType<typeof getJobsNeedingScoring>>["preferences"];
  try {
    if (options.scope === "all") await markJobsForRescore(supabase, profileId, options);
    ({ jobs: needsScoring, preferences } = await getJobsNeedingScoring(supabase, profileId));
    needsScoring = needsScoring.filter((job) =>
      scoreFilterIncludes({ status: job.status, ageDays: jobAgeDays(job) }, options),
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }

  if (!preferences || !isReadyForScoring(preferences)) {
    return NextResponse.json(
      { error: "Add your skills or CV in AI Scoring Preferences first" },
      { status: 400 },
    );
  }

  if (needsScoring.length === 0) {
    return NextResponse.json({ jobsScored: 0 });
  }

  const { data: runData, error: runError } = await supabase
    .from("score_runs")
    .insert({
      user_id: CURRENT_USER_ID,
      profile_id: profileId,
      status: "running",
      total: needsScoring.length,
    })
    .select()
    .single();

  if (runError) {
    return NextResponse.json({ error: String(runError) }, { status: 500 });
  }

  after(async () => {
    try {
      await runScorePipeline(runData.id, needsScoring, preferences, { stopAt });
    } catch (err) {
      console.error("Score pipeline failed:", err);
    }
  });

  return NextResponse.json({ runId: runData.id });
}
