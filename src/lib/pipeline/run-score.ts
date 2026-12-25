import { getSupabaseServerClient, CURRENT_USER_ID, selectAll } from "@/lib/supabase";
import { CHUNK_SIZE, chunk, FACTS_VERSION, scoreChunk, type ScoringGeo } from "@/lib/ai/job-scorer";
import { getPlaceIndex } from "@/lib/geo/load";
import { resolveHomes } from "@/lib/geo/places";
import { parseDbTimestamp } from "@/lib/db-time";
import { MANUAL_PLATFORM } from "@/lib/mock-data";
import { scoreFilterIncludes, type ScoreOptions } from "@/lib/rescore";
import { OpenRouterError, SCORING_MODEL } from "@/lib/openrouter";
import { isOfficeOk, SCORING_VERSION } from "@/lib/scoring-rules";
import type { DbJob, Preferences } from "@/lib/types";

// How many batches are scored at the same time. Each of these "workers" takes
// the next batch as soon as its own is done, so one slow batch holds up only
// itself, not a whole round of others.
const CONCURRENCY = 6;

// Hard ceiling on a single batch. It makes two to three AI calls (read the
// postings, match them, maybe check a dealbreaker), normally 5–15 seconds in
// all. Past this the batch's requests are aborted, not just ignored, and the
// batch is tried once more.
const CHUNK_TIMEOUT_MS = 75_000;

// One retry per chunk soaks up transient provider errors (429s, 5xx, brief
// network blips) so a whole run doesn't finish with holes in it.
const CHUNK_RETRIES = 1;
const RETRY_DELAY_MS = 2_000;

// Vercel ends the function after `maxDuration` (300 s on /api/score), with no
// warning and no chance to write anything — the run then looked frozen until
// the stale-run reaper caught it. So a run ends itself first: after
// RUN_TIME_BUDGET_MS it starts no new batches, RUN_HARD_STOP_MS later it
// aborts the ones still in flight, and it reports "completed" with jobs left.
// The browser then starts the next part (the left jobs are still unscored or
// outdated, so a plain "pending" run picks them up).
export const RUN_TIME_BUDGET_MS = 230_000;
const RUN_HARD_STOP_MS = 30_000;

// While a run is going it writes a heartbeat and checks for Cancel this often.
// Cancel aborts the AI requests in flight, so it takes effect within seconds.
const TICK_MS = 4_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Settles when the signal fires — rejects with its reason. */
function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

async function scoreChunkResilient(
  jobChunk: DbJob[],
  preferences: Preferences,
  geo: ScoringGeo | null,
  runSignal: AbortSignal,
): Promise<Awaited<ReturnType<typeof scoreChunk>>> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= CHUNK_RETRIES; attempt++) {
    const signal = AbortSignal.any([runSignal, AbortSignal.timeout(CHUNK_TIMEOUT_MS)]);
    try {
      // The race makes sure the batch ends even if some step ignores the signal.
      return await Promise.race([
        scoreChunk(jobChunk, preferences, geo, { signal }),
        whenAborted(signal),
      ]);
    } catch (error) {
      lastError = error;
      if (runSignal.aborted) throw error; // cancelled or out of time: no retry
      // A bad API key or an unknown model slug fails identically every time —
      // burning a retry (and the whole run) on it just wastes the user's minutes.
      if (error instanceof OpenRouterError && error.isPermanent) throw error;
      if (attempt < CHUNK_RETRIES) await sleep(RETRY_DELAY_MS);
    }
  }
  throw lastError;
}

/**
 * The place data and the candidate's cities, once per run. The place data is
 * always loaded — every job card shows where the job is — but cities only
 * count when office work is accepted. A city that doesn't resolve is skipped,
 * never guessed: no city at all means no distance rule.
 */
async function scoringGeo(preferences: Preferences): Promise<ScoringGeo> {
  const index = await getPlaceIndex();
  if (!isOfficeOk(preferences)) return { index, homes: [] };
  const { homes, unresolved } = resolveHomes(index, preferences.work_locations ?? []);
  if (unresolved.length > 0) {
    console.warn(`Work locations not found, ignored: ${unresolved.join(", ")}`);
  }
  return { index, homes };
}

type JobWithMatchInfo = DbJob & {
  job_matches: { id: string; stale_at: string | null; scoring_version: number } | null;
};

// Jobs that have never been scored AND jobs whose score went stale (preferences
// changed since, or scored by an older version of the scoring logic) — one
// action, "keep my scores current", shared by /api/score (manual button) and
// /api/cron/scrape (automated run).
export async function getJobsNeedingScoring(
  supabase: ReturnType<typeof getSupabaseServerClient>,
  profileId: string,
): Promise<{ jobs: DbJob[]; preferences: Preferences | null }> {
  const [{ data: preferences }, jobs] = await Promise.all([
    supabase.from("preferences").select("*").eq("profile_id", profileId).single(),
    // Paged read: a plain select stops at Supabase's 1000-row cap.
    // A failed query must not read as "nothing to score" — that is how a missing
    // migration (job_matches.scoring_version) silently turned the Adjust score
    // button into a no-op.
    selectAll<JobWithMatchInfo>((from, to) =>
      supabase
        .from("jobs")
        .select("*, job_matches(id, stale_at, scoring_version)")
        .eq("profile_id", profileId)
        .neq("platform", MANUAL_PLATFORM) // tracked by hand, never AI-scored
        .order("id")
        .range(from, to),
    ).catch((e: Error) => {
      throw new Error(`Loading jobs to score failed: ${e.message}`);
    }),
  ]);

  const needsScoring = jobs.filter(
    (job) =>
      job.job_matches === null ||
      job.job_matches.stale_at !== null ||
      job.job_matches.scoring_version < SCORING_VERSION,
  );

  return { jobs: needsScoring, preferences: (preferences as Preferences) ?? null };
}

/** Days since the job was posted (or scraped, without a posting date) — as the dashboard shows it. */
export function jobAgeDays(job: Pick<DbJob, "posted_date" | "created_at">): number {
  const posted = parseDbTimestamp(job.posted_date || job.created_at).getTime();
  return Math.max(0, Math.floor((Date.now() - posted) / 86400000));
}

/**
 * "Rescore all": marks the scores of every job the filters allow as outdated,
 * so the normal needs-scoring run picks them up — and a run that is cancelled
 * or cut off halfway resumes with Adjust score instead of starting over.
 */
export async function markJobsForRescore(
  supabase: ReturnType<typeof getSupabaseServerClient>,
  profileId: string,
  options: ScoreOptions,
): Promise<void> {
  type Row = Pick<DbJob, "id" | "status" | "posted_date" | "created_at">;
  const rows = await selectAll<Row>((from, to) =>
    supabase
      .from("jobs")
      .select("id, status, posted_date, created_at")
      .eq("profile_id", profileId)
      .neq("platform", MANUAL_PLATFORM)
      .order("id")
      .range(from, to),
  );
  const ids = rows
    .filter((row) => scoreFilterIncludes({ status: row.status, ageDays: jobAgeDays(row) }, options))
    .map((row) => row.id);
  const now = new Date().toISOString();
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase
      .from("job_matches")
      .update({ stale_at: now })
      .in("job_id", ids.slice(i, i + 200));
    if (error) throw new Error(`Marking jobs for rescoring failed: ${error.message}`);
  }
}

export interface ScorePipelineResult {
  scored: number;
  failed: number;
}

// A 'running' score_run whose heartbeat (updated_at) is older than this has lost
// its worker — a function Vercel ended, a killed dev process. Flip it to
// 'failed' so callers stop treating it as in-progress. A live run writes a
// heartbeat every TICK_MS, whatever its batches are doing, so this can be short.
const STALE_RUN_MS = 90 * 1000;

/**
 * Mark any of this user's score_runs that are stuck in 'running' with a stale
 * heartbeat as 'failed'. Safe to call before starting a new run and on every
 * status poll. Returns the ids it reaped.
 */
export async function failStaleScoreRuns(
  supabase: ReturnType<typeof getSupabaseServerClient>,
): Promise<string[]> {
  const cutoff = new Date(Date.now() - STALE_RUN_MS).toISOString();
  const { data, error } = await supabase
    .from("score_runs")
    .update({
      status: "failed",
      ended_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      errors: { message: "Run stalled — no progress heartbeat" },
    })
    .eq("user_id", CURRENT_USER_ID)
    .eq("status", "running")
    .lt("updated_at", cutoff)
    .select("id");

  if (error) {
    console.error("failStaleScoreRuns failed:", error);
    return [];
  }
  return (data ?? []).map((r) => r.id as string);
}

export interface ScorePipelineOptions {
  /** When the run must end itself, in ms since epoch. Default: RUN_TIME_BUDGET_MS from now. */
  stopAt?: number;
  /** For tests: how often to heartbeat and check for Cancel. */
  tickMs?: number;
}

export async function runScorePipeline(
  runId: string,
  jobs: DbJob[],
  preferences: Preferences,
  options: ScorePipelineOptions = {},
): Promise<ScorePipelineResult> {
  const supabase = getSupabaseServerClient();
  const chunks = chunk(jobs, CHUNK_SIZE);
  const stopAt = options.stopAt ?? Date.now() + RUN_TIME_BUDGET_MS;
  const errors: Record<string, string> = {};
  // `scored` counts jobs that actually got a match row; `failed` counts jobs
  // that came back without one. Jobs of batches stopped by Cancel or the time
  // limit are neither: they stay unscored and the next run picks them up.
  let scored = 0;
  let failed = 0;
  let completedChunks = 0;
  let cancelled = false;
  // Set by a chunk that failed for a reason no other chunk can survive either
  // (bad key, unknown model): the run aborts in seconds instead of grinding
  // every chunk against the same wall.
  let fatalError: unknown = null;
  // Fired by Cancel, the hard time limit or a fatal error: aborts every AI
  // request in flight.
  const stop = new AbortController();

  const counters = () => ({
    scored,
    failed,
    completed_chunks: completedChunks,
    // Persist errors as they happen, not just at the end — a cancelled run
    // used to discard every diagnostic it had collected.
    errors: Object.keys(errors).length > 0 ? errors : null,
  });

  // Heartbeat: any write that means "this run is still alive". /api/score/status
  // and /api/score treat a 'running' row whose updated_at has gone stale as a
  // dead run and fail it, so the UI never polls a zombie forever. Guarded: a
  // failed bookkeeping write must not end the run.
  const heartbeat = async (fields: Record<string, unknown> = {}) => {
    try {
      await supabase
        .from("score_runs")
        .update({ ...fields, updated_at: new Date().toISOString() })
        .eq("id", runId);
    } catch (error) {
      console.error("score_runs heartbeat failed:", error);
    }
  };

  // Runs beside the workers: keeps the heartbeat going even while every batch
  // waits on a slow AI call, notices Cancel, and enforces the hard time limit.
  let ticking = false;
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      if (Date.now() >= stopAt + RUN_HARD_STOP_MS) {
        stop.abort(new Error("Run reached its time limit"));
        return;
      }
      const { data: current } = await supabase
        .from("score_runs")
        .select("status")
        .eq("id", runId)
        .single();
      if (current?.status === "cancelled") {
        cancelled = true;
        stop.abort(new Error("Cancelled"));
        return;
      }
      await heartbeat(counters());
    } catch (error) {
      console.error("score_runs tick failed:", error);
    } finally {
      ticking = false;
    }
  };

  const scoreOne = async (index: number, geo: ScoringGeo) => {
    const jobChunk = chunks[index];
    try {
      const { results, read } = await scoreChunkResilient(jobChunk, preferences, geo, stop.signal);
      // Keep what was read, so the next change of preferences doesn't
      // read these postings again. Losing it only costs a re-read.
      await Promise.all(
        read.map(({ job_id, ...facts }) =>
          supabase
            .from("jobs")
            .update({ facts, facts_version: FACTS_VERSION })
            .eq("id", job_id)
            .then(({ error }) => {
              if (error) console.error("Storing posting facts failed:", error.message);
            }),
        ),
      );
      if (results.length > 0) {
        const { error } = await supabase.from("job_matches").upsert(
          results.map((r) => ({
            ...r,
            user_id: CURRENT_USER_ID,
            profile_id: preferences.profile_id,
            stale_at: null,
            scoring_version: SCORING_VERSION,
          })),
          { onConflict: "job_id" },
        );
        if (error) throw error;
      }
      scored += results.length;
      // The model skipped some jobs in this chunk. They keep no match row, so
      // the next run picks them up again.
      const missing = jobChunk.length - results.length;
      if (missing > 0) {
        failed += missing;
        errors[`chunk_${index}`] =
          `${missing} of ${jobChunk.length} jobs came back without a score`;
      }
      completedChunks += 1;
    } catch (error) {
      // Stopped from outside: not a failure of this batch, it is simply left.
      if (stop.signal.aborted) return;
      console.error(`Scoring chunk failed:`, error);
      failed += jobChunk.length;
      completedChunks += 1;
      errors[`chunk_${index}`] = String(error);
      if (error instanceof OpenRouterError && error.isPermanent) {
        fatalError = error;
        stop.abort(error);
      }
    }
  };

  let next = 0;
  const worker = async (geo: ScoringGeo) => {
    while (!stop.signal.aborted) {
      if (Date.now() >= stopAt) return; // out of time: the rest is for the next part
      const index = next++;
      if (index >= chunks.length) return;
      await scoreOne(index, geo);
    }
  };

  const ticker = setInterval(() => void tick(), options.tickMs ?? TICK_MS);
  try {
    await heartbeat({
      total_chunks: chunks.length,
      completed_chunks: 0,
      scored: 0,
      failed: 0,
      model: SCORING_MODEL,
    });

    const geo = await scoringGeo(preferences);
    const workers = Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, () => worker(geo)),
    );
    // Once stopped, don't wait on a step that ignores the signal (a hung
    // database write): what finished is saved, the rest stays for next time.
    await Promise.race([workers, whenAborted(stop.signal).catch(() => undefined)]);
    clearInterval(ticker);

    if (fatalError) throw fatalError;

    if (cancelled) {
      await heartbeat(counters());
      return { scored, failed };
    }

    // Only a run still 'running' becomes 'completed' — a Cancel that landed
    // after the last tick wins. Jobs left by the time limit (no new batch after stopAt, or
    // aborted at the hard stop) make scored + failed < total; the browser
    // reads that as "start the next part", so it isn't listed as an error.
    await supabase
      .from("score_runs")
      .update({
        status: "completed",
        ended_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...counters(),
      })
      .eq("id", runId)
      .eq("status", "running");

    return { scored, failed };
  } catch (error) {
    clearInterval(ticker);
    await supabase
      .from("score_runs")
      .update({
        status: "failed",
        ended_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...counters(),
        errors: { ...errors, message: String(error) },
      })
      .eq("id", runId);
    throw error;
  }
}
