import { getJobsNeedingScoring, runScorePipeline } from "@/lib/pipeline/run-score";
import { isReadyForScoring } from "@/lib/preferences";
import { CURRENT_USER_ID, getSupabaseServerClient } from "@/lib/supabase";

/** Scores what a profile has unscored or outdated, until stopAt (ms since epoch). */
export async function scoreProfile(
  profileId: string,
  stopAt: number,
): Promise<{ scored: number; remaining: number }> {
  const supabase = getSupabaseServerClient();
  const { jobs, preferences } = await getJobsNeedingScoring(supabase, profileId);
  // No skills or CV yet: every posting would be judged against nothing.
  if (!preferences || !isReadyForScoring(preferences) || jobs.length === 0) {
    return { scored: 0, remaining: 0 };
  }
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
  if (error) throw new Error(error.message);
  const { scored } = await runScorePipeline(scoreRun.id, jobs, preferences, { stopAt });
  return { scored, remaining: jobs.length - scored };
}
