import {
  automationMessage,
  MAX_SCORE_ROUNDS,
  planSteps,
  runSlot,
  type AutomationStep,
  type GoodJob,
} from "@/lib/automation";
import { loadAutomation } from "@/lib/automation-server";
import { chancesAtLeast } from "@/lib/chance";
import { failStaleScoreRuns, RUN_TIME_BUDGET_MS } from "@/lib/pipeline/run-score";
import { failStaleScrapeRuns, runScrapePipeline } from "@/lib/pipeline/run-scrape";
import { scoreProfile } from "@/lib/pipeline/score-profile";
import { CURRENT_USER_ID, getSupabaseServerClient } from "@/lib/supabase";
import { sendTelegram } from "@/lib/telegram";
import type { Settings } from "@/lib/types";

// A bit longer than a call can live (maxDuration 300 s), so two never overlap.
const LOCK_MS = 330_000;

interface RunRow {
  run_date: string;
  status: string;
  steps: AutomationStep[];
  step_index: number;
  score_rounds: number;
  locked_until: string | null;
  packs: Record<string, string[]>;
  jobs_stored: number;
  jobs_scored: number;
  errors: string[];
  started_at: string;
}

/**
 * Does the next step of today's run, if there is one. Called every 5 minutes by
 * the database (migration 044) during the run window.
 */
export async function runNextStep(now = new Date()): Promise<{ status: string; step?: string }> {
  const { ready, settings, profiles } = await loadAutomation();
  if (!ready) return { status: "migration missing" };
  if (!settings.enabled) return { status: "off" };
  const slot = runSlot(now, settings.run_time);
  if (!slot) return { status: "not due" };

  const supabase = getSupabaseServerClient();
  const runs = () => supabase.from("automation_runs");
  const load = async () => {
    const { data, error } = await runs()
      .select("*")
      .eq("user_id", CURRENT_USER_ID)
      .eq("run_date", slot)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data as RunRow | null;
  };

  let run = await load();
  if (!run) {
    // A run from another day that never finished won't be picked up again.
    await runs()
      .update({ status: "failed", ended_at: now.toISOString() })
      .eq("user_id", CURRENT_USER_ID)
      .eq("status", "running");
    // The primary key lets only one of two simultaneous calls create the row.
    const { error } = await runs().insert({
      user_id: CURRENT_USER_ID,
      run_date: slot,
      steps: planSteps(profiles, settings),
    });
    if (error && error.code !== "23505") throw new Error(error.message);
    run = await load();
  }
  if (!run || run.status !== "running") return { status: "done" };
  if (run.locked_until && new Date(run.locked_until) > now) return { status: "busy" };

  // Move on *before* working: a step that dies halfway is skipped, never paid for twice.
  const index = run.step_index;
  const step = run.steps[index];
  const packs =
    step?.type === "scrape"
      ? {
          ...run.packs,
          [step.profileId]: [...(run.packs[step.profileId] ?? []), step.pack],
        }
      : run.packs;
  let claim = runs()
    .update({
      step_index: index + 1,
      packs,
      locked_until: new Date(now.getTime() + LOCK_MS).toISOString(),
    })
    .eq("user_id", CURRENT_USER_ID)
    .eq("run_date", slot)
    .eq("status", "running")
    .eq("step_index", index);
  claim = run.locked_until
    ? claim.eq("locked_until", run.locked_until)
    : claim.is("locked_until", null);
  const { data: claimed, error: claimError } = await claim.select("run_date");
  if (claimError) throw new Error(claimError.message);
  if (!claimed?.length) return { status: "busy" };

  const save = async (fields: Record<string, unknown>) => {
    const { error } = await runs()
      .update({ locked_until: null, ...fields })
      .eq("user_id", CURRENT_USER_ID)
      .eq("run_date", slot);
    if (error) throw new Error(error.message);
  };

  if (!step) {
    const good = await goodJobsSince(run.started_at);
    const nameOf = (id: string) => profiles.find((p) => p.id === id)?.name ?? "";
    await save({
      status: run.errors.length > 0 && run.jobs_stored === 0 ? "failed" : "completed",
      good_jobs: good.length,
      ended_at: new Date().toISOString(),
    });
    if (settings.telegram_enabled) {
      await sendTelegram(
        automationMessage(
          good.map((job) => ({ ...job, profile: nameOf(job.profile) })),
          run.errors.length,
        ),
      );
    }
    return { status: "completed" };
  }

  const label = `${step.type} ${step.profile}${step.type === "scrape" ? `: ${step.pack}` : ""}`;
  try {
    if (step.type === "scrape") {
      const { scraped, stored } = await scrape(step, settings.max_age_days);
      await save({
        jobs_stored: run.jobs_stored + stored,
        errors: scraped === 0 ? [...run.errors, `${label}: nothing found`] : run.errors,
      });
    } else {
      await failStaleScoreRuns(supabase);
      const { scored, remaining } = await scoreProfile(
        step.profileId,
        now.getTime() + RUN_TIME_BUDGET_MS,
      );
      // Out of time with jobs left: the same step again, unless it gets nowhere.
      const again = remaining > 0 && scored > 0 && run.score_rounds + 1 < MAX_SCORE_ROUNDS;
      await save({
        jobs_scored: run.jobs_scored + scored,
        step_index: again ? index : index + 1,
        score_rounds: again ? run.score_rounds + 1 : 0,
      });
    }
  } catch (error) {
    console.error(`Automation step "${label}" failed:`, error);
    const message = error instanceof Error ? error.message : String(error);
    await save({ score_rounds: 0, errors: [...run.errors, `${label}: ${message}`.slice(0, 300)] });
  }
  return { status: "running", step: label };
}

/** One pack with its own keywords and posting age — the saved search settings stay as they are. */
async function scrape(step: Extract<AutomationStep, { type: "scrape" }>, maxAgeDays: number) {
  const supabase = getSupabaseServerClient();
  const { data: saved, error } = await supabase
    .from("settings")
    .select("*")
    .eq("profile_id", step.profileId)
    .single();
  if (error) throw new Error(error.message);
  const settings = {
    ...(saved as Settings),
    scraper_search_keywords: step.keywords,
    scraper_max_posting_age_days: maxAgeDays,
  };
  await failStaleScrapeRuns(supabase);
  const { data: scrapeRun, error: runError } = await supabase
    .from("scrape_runs")
    .insert({ user_id: CURRENT_USER_ID, profile_id: step.profileId, status: "running" })
    .select()
    .single();
  if (runError) throw new Error(runError.message);
  return runScrapePipeline(scrapeRun.id, settings);
}

/** Jobs found since the run started that are rated good or better. */
async function goodJobsSince(startedAt: string): Promise<GoodJob[]> {
  const { data, error } = await getSupabaseServerClient()
    .from("jobs")
    .select("title, profile_id, job_matches!inner(chance, work_arrangement)")
    .eq("user_id", CURRENT_USER_ID)
    .gte("created_at", startedAt)
    .in("job_matches.chance", chancesAtLeast("good"));
  if (error) {
    console.error("Loading good jobs failed:", error.message);
    return [];
  }
  type Match = { work_arrangement: string | null };
  return (
    data as unknown as { title: string; profile_id: string; job_matches: Match | Match[] }[]
  ).map(({ title, profile_id, job_matches }) => ({
    title,
    profile: profile_id,
    work: (Array.isArray(job_matches) ? job_matches[0] : job_matches)?.work_arrangement ?? null,
  }));
}
