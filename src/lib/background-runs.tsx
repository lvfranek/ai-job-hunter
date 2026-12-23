"use client";

import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import type { ScoreOptions } from "@/lib/rescore";

// Scrapes and scoring runs execute on the server (`after` in /api/scrape and
// /api/score) and never cared what the browser did — but the polling, progress
// and outcome used to live in the dashboard and died with it on every page
// change. This provider sits in the root layout, so following a run survives
// navigation, and on a fresh load it picks up any run that is still going.

const POLL_MS = 1500;
// Stop following after this many failed status requests in a row.
const MAX_POLL_ERRORS = 5;
// Wall-clock caps — the server's stale-run reaper is the real stop signal,
// these only keep a client from polling forever if that somehow never fires.
const SCRAPE_MAX_POLL_MS = 40 * 60 * 1000;
const SCORE_MAX_POLL_MS = 30 * 60 * 1000;
// Pull fresh scores into the list while a run is going so the ranking reorders
// live. Throttled — chunks land in bursts and a full refetch per poll would be
// wasteful.
const SCORE_REFRESH_MS = 3000;
// How long a finished run's outcome stays on screen.
const OUTCOME_MS = 8000;
// A scoring run ends itself before the server's time limit and the browser
// starts the next part. This many parts at most, and only while each one
// scores something — a run that gets nowhere must not restart forever.
const MAX_SCORE_PARTS = 15;

export type ScrapeProgress = { found: number; completedRuns: number; totalRuns: number };

export type ScoreReport = {
  scored: number;
  failed: number;
  total: number;
  errorSummary: Record<string, number>;
};

type ScrapeStatus = {
  status: string;
  jobsFound?: number;
  jobsStored?: number;
  portalCounts?: Record<string, number>;
  totalRuns?: number;
  completedRuns?: number;
  stalled?: boolean;
};

type ScoreStatus = {
  status: string;
  scored?: number;
  failed?: number;
  total?: number;
  totalChunks?: number;
  completedChunks?: number;
  model?: string | null;
  errorSummary?: Record<string, number>;
  stalled?: boolean;
};

type BackgroundRuns = {
  isScraping: boolean;
  scrapeProgress: ScrapeProgress;
  /** Jobs per board from the last scrape followed in this session. */
  lastPortalCounts: Record<string, number> | null;
  /** How the last scrape ended; cleared after a few seconds. */
  scrapeOutcome: string | null;
  /** Why the last scrape in this session couldn't even start (no run was created). */
  scrapeStartError: string | null;
  startScrape: () => void;

  isScoring: boolean;
  /** Short: that a run is going and how far it is, then how it ended (cleared after a few seconds). */
  scoreStatus: string | null;
  /** The rest, for the ⓘ while a run is going: part, batch, jobs left, model, … */
  scoreDetails: string[] | null;
  /** Post-run summary: what got scored, what didn't, and why. */
  scoreReport: ScoreReport | null;
  dismissScoreReport: () => void;
  /** Without options: new and outdated scores, every job. */
  startScore: (options?: ScoreOptions) => void;
  cancelScore: () => void;
  /** Cancel was clicked and the run hasn't stopped yet. */
  isCancellingScore: boolean;

  /** Bumped whenever the job list may have changed — refetch when it does. */
  jobsVersion: number;
};

const BackgroundRunsContext = createContext<BackgroundRuns | null>(null);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function formatEta(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * Poll a status endpoint until `onStatus` reports the run is done — but never
 * forever: a run of failed requests or the wall-clock cap ends it too.
 */
async function pollRun<T>(
  url: string,
  maxMs: number,
  onStatus: (status: T) => boolean,
): Promise<{ last: T | null; reason: "done" | "error" | "timeout" }> {
  const startedAt = Date.now();
  let last: T | null = null;
  let consecutiveErrors = 0;
  for (;;) {
    await sleep(POLL_MS);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`status ${res.status}`);
      last = (await res.json()) as T;
      consecutiveErrors = 0;
      if (onStatus(last)) return { last, reason: "done" };
    } catch (err) {
      console.error(`Polling ${url} failed:`, err);
      if (++consecutiveErrors >= MAX_POLL_ERRORS) return { last, reason: "error" };
    }
    if (Date.now() - startedAt > maxMs) return { last, reason: "timeout" };
  }
}

async function findActiveRun(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data.activeRunId === "string" ? data.activeRunId : null;
  } catch {
    return null;
  }
}

export function BackgroundRunsProvider({ children }: { children: React.ReactNode }) {
  const [isScraping, setIsScraping] = useState(false);
  const [scrapeProgress, setScrapeProgress] = useState<ScrapeProgress>({
    found: 0,
    completedRuns: 0,
    totalRuns: 0,
  });
  const [lastPortalCounts, setLastPortalCounts] = useState<Record<string, number> | null>(null);
  const [scrapeOutcome, setScrapeOutcome] = useState<string | null>(null);
  const [scrapeStartError, setScrapeStartError] = useState<string | null>(null);
  const [isScoring, setIsScoring] = useState(false);
  const [scoreStatus, setScoreStatus] = useState<string | null>(null);
  const [scoreReport, setScoreReport] = useState<ScoreReport | null>(null);
  const [isCancellingScore, setIsCancellingScore] = useState(false);
  const [scoreDetails, setScoreDetails] = useState<string[] | null>(null);
  const [jobsVersion, setJobsVersion] = useState(0);
  // Refs, not state: the start functions and the resume check race each other
  // across awaits and must see the latest value synchronously.
  const scrapeBusy = useRef(false);
  const scoreBusy = useRef(false);
  const scoreRunId = useRef<string | null>(null);
  const scoreCancelled = useRef(false);

  const refreshJobs = () => setJobsVersion((v) => v + 1);

  useEffect(() => {
    if (!scrapeOutcome) return;
    const t = setTimeout(() => setScrapeOutcome(null), OUTCOME_MS);
    return () => clearTimeout(t);
  }, [scrapeOutcome]);

  useEffect(() => {
    if (isScoring || !scoreStatus) return;
    const t = setTimeout(() => setScoreStatus(null), OUTCOME_MS);
    return () => clearTimeout(t);
  }, [isScoring, scoreStatus]);

  /** Start a scrape, or with `resumeRunId` follow one that is already running. */
  async function runScrape(resumeRunId?: string) {
    if (scrapeBusy.current) return;
    scrapeBusy.current = true;
    setIsScraping(true);
    setScrapeOutcome(null);
    setScrapeStartError(null);
    setScrapeProgress({ found: 0, completedRuns: 0, totalRuns: 0 });
    let outcome: string | null = null;
    let runId = resumeRunId;

    try {
      if (!runId) {
        const res = await fetch("/api/scrape", { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Scrape failed");
        runId = data.runId as string;
      }

      const { last, reason } = await pollRun<ScrapeStatus>(
        `/api/scrape/status?runId=${runId}`,
        SCRAPE_MAX_POLL_MS,
        (s) => {
          setScrapeProgress({
            found: s.jobsFound ?? 0,
            completedRuns: s.completedRuns ?? 0,
            totalRuns: s.totalRuns ?? 0,
          });
          return s.status !== "running" || s.stalled === true;
        },
      );

      if (last) setLastPortalCounts(last.portalCounts ?? null);
      if (reason !== "done") outcome = "Lost track of the scrape — reload to check on it";
      else if (last?.status === "completed")
        outcome = `Scrape finished · ${last.jobsFound ?? 0} found, ${last.jobsStored ?? 0} new`;
      else outcome = "Scrape failed";
    } catch (error) {
      console.error("Scrape failed:", error);
      outcome = error instanceof Error ? error.message : "Scrape failed";
      if (!runId) setScrapeStartError(outcome);
    } finally {
      scrapeBusy.current = false;
      setIsScraping(false);
      setScrapeOutcome(outcome);
      refreshJobs();
    }
  }

  /** Start a scoring run; returns its id, or null when there was nothing to score. */
  async function startScoreRun(options: ScoreOptions | undefined): Promise<string | null> {
    const res = await fetch("/api/score", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options ?? {}),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Scoring failed");
    return typeof data.runId === "string" ? data.runId : null;
  }

  /**
   * Start scoring, or with `resumeRunId` follow a run that is already going.
   * The server ends a run before its time limit (or loses it when the function
   * is killed); while parts keep scoring jobs, the next part starts on its own.
   */
  async function runScore(resumeRunId?: string, options?: ScoreOptions) {
    if (scoreBusy.current) return;
    scoreBusy.current = true;
    scoreCancelled.current = false;
    setIsScoring(true);
    setIsCancellingScore(false);
    setScoreStatus(resumeRunId ? "Scoring…" : "Starting…");
    setScoreReport(null);
    let outcome: string | null = null;

    // Across parts: jobs scored by earlier parts, and the first part's total.
    let scoredBefore = 0;
    let overallTotal = 0;

    try {
      let runId: string | null = resumeRunId ?? null;
      for (let part = 1; ; part++) {
        if (!runId) {
          // Later parts only take what is still unscored or outdated — "all"
          // would mark everything outdated again and start over.
          const partOptions =
            part === 1 ? options : options && { ...options, scope: "pending" as const };
          runId = await startScoreRun(partOptions);
          if (!runId) {
            if (part === 1)
              outcome = options ? "No jobs match these filters" : "Scores already up to date";
            break;
          }
        }
        scoreRunId.current = runId;
        if (scoreCancelled.current) {
          // Cancel was clicked while this part was starting: stop it too.
          await fetch("/api/score/cancel", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ runId }),
          }).catch(() => undefined);
        }
        const last = await followScoreRun(
          runId,
          part,
          scoredBefore,
          overallTotal,
          !resumeRunId || part > 1,
        );

        const scored = last?.scored ?? 0;
        const failed = last?.failed ?? 0;
        const total = last?.total ?? 0;
        if (part === 1) overallTotal = total;
        const status = last?.status ?? "unknown";
        // Left by the time limit (completed with jobs to go) or by a killed
        // function (reaped as stalled): worth another part if this one got
        // somewhere.
        const unfinished =
          (status === "completed" && scored + failed < total) ||
          (status === "failed" && last?.stalled === true);
        const allScored = scoredBefore + scored;

        if (unfinished && scored > 0 && part < MAX_SCORE_PARTS && !scoreCancelled.current) {
          scoredBefore = allScored;
          runId = null;
          continue;
        }

        setScoreReport({
          scored: allScored,
          failed,
          total: overallTotal,
          errorSummary: last?.errorSummary ?? {},
        });
        if (status === "completed" && !unfinished) {
          outcome =
            failed > 0
              ? `Scored ${allScored}/${overallTotal} — ${failed} failed`
              : `Scored ${allScored} job${allScored === 1 ? "" : "s"}`;
        } else if (status === "cancelled" || scoreCancelled.current) {
          outcome = `Cancelled at ${allScored}/${overallTotal}`;
        } else {
          // failed, stalled without progress, lost track — successful batches
          // are already saved, so one more click picks up where it left off.
          outcome = `Stopped at ${allScored}/${overallTotal} — progress saved, click Adjust score to finish`;
        }
        break;
      }
    } catch (error) {
      console.error("Scoring failed:", error);
      outcome = error instanceof Error ? error.message : "Scoring failed";
    } finally {
      scoreRunId.current = null;
      scoreBusy.current = false;
      setIsScoring(false);
      setIsCancellingScore(false);
      setScoreDetails(null);
      setScoreStatus(outcome);
      refreshJobs();
    }
  }

  /** Poll one scoring run until it ends, showing its progress; returns its last status. */
  async function followScoreRun(
    runId: string,
    part: number,
    scoredBefore: number,
    overallTotal: number,
    watchedFromStart: boolean,
  ): Promise<ScoreStatus | null> {
    // ETA baseline: when we started watching and how many batches were done
    // by then — a resumed run may already be halfway through.
    let baseline: { at: number; chunks: number } | null = watchedFromStart
      ? { at: Date.now(), chunks: 0 }
      : null;
    let lastRefreshAt = 0;
    let lastRefreshedScored = 0;

    const { last, reason } = await pollRun<ScoreStatus>(
      `/api/score/status?runId=${runId}`,
      SCORE_MAX_POLL_MS,
      (s) => {
        const scored = s.scored ?? 0;
        const total = s.total ?? 0;
        const failed = s.failed ?? 0;
        const totalChunks = s.totalChunks ?? 0;
        const completedChunks = s.completedChunks ?? 0;
        baseline ??= { at: Date.now(), chunks: completedChunks };

        // On screen only that it's scoring and how far; the rest goes behind the ⓘ.
        const shownTotal = part > 1 ? overallTotal : total;
        const done = scoredBefore + scored;
        setScoreStatus(
          shownTotal > 0
            ? `Scoring · ${Math.min(100, Math.floor((done / shownTotal) * 100))} %`
            : "Scoring · starting…",
        );

        const details: string[] = [];
        if (shownTotal > 0) {
          details.push(
            `${done} of ${shownTotal} jobs scored, ${Math.max(0, shownTotal - done)} left`,
          );
        }
        if (failed > 0) details.push(`${failed} failed (tried again in the next part)`);
        if (totalChunks > 0) details.push(`Batch ${completedChunks} of ${totalChunks}`);
        details.push(
          part > 1 ? `Part ${part} — the server stops each part before its time limit` : "Part 1",
        );
        const chunksSeen = completedChunks - baseline.chunks;
        if (chunksSeen > 0 && completedChunks < totalChunks) {
          const perChunk = (Date.now() - baseline.at) / chunksSeen;
          details.push(
            `About ${formatEta(perChunk * (totalChunks - completedChunks))} left in this part`,
          );
        }
        if (s.model) details.push(`Model: ${s.model.split("/").pop()}`);
        setScoreDetails(details);

        if (scored > lastRefreshedScored && Date.now() - lastRefreshAt > SCORE_REFRESH_MS) {
          lastRefreshedScored = scored;
          lastRefreshAt = Date.now();
          refreshJobs();
        }

        return s.status !== "running";
      },
    );
    return reason === "done" ? last : last && { ...last, status: "unknown" };
  }

  async function cancelScore() {
    if (!scoreRunId.current || scoreCancelled.current) return;
    scoreCancelled.current = true;
    setIsCancellingScore(true);
    try {
      const res = await fetch("/api/score/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: scoreRunId.current }),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
    } catch (error) {
      // The run goes on: let the user try again.
      console.error("Cancel failed:", error);
      scoreCancelled.current = false;
      setIsCancellingScore(false);
    }
  }

  // After a reload (or a run kicked off by the cron endpoint), reattach to
  // whatever the server is still working on.
  const resumeActiveRuns = useEffectEvent(
    (scrapeRunId: string | null, scoreRunIdToResume: string | null) => {
      if (scrapeRunId) runScrape(scrapeRunId);
      if (scoreRunIdToResume) runScore(scoreRunIdToResume);
    },
  );

  useEffect(() => {
    let ignore = false;
    Promise.all([findActiveRun("/api/scrape/status"), findActiveRun("/api/score/status")]).then(
      ([scrapeRunId, scoreRunIdToResume]) => {
        if (!ignore) resumeActiveRuns(scrapeRunId, scoreRunIdToResume);
      },
    );
    return () => {
      ignore = true;
    };
  }, []);

  return (
    <BackgroundRunsContext.Provider
      value={{
        isScraping,
        scrapeProgress,
        lastPortalCounts,
        scrapeOutcome,
        scrapeStartError,
        startScrape: () => void runScrape(),
        isScoring,
        scoreStatus,
        scoreDetails,
        scoreReport,
        dismissScoreReport: () => setScoreReport(null),
        startScore: (options) => void runScore(undefined, options),
        cancelScore: () => void cancelScore(),
        isCancellingScore,
        jobsVersion,
      }}
    >
      {children}
    </BackgroundRunsContext.Provider>
  );
}

export function useBackgroundRuns() {
  const ctx = useContext(BackgroundRunsContext);
  if (!ctx) throw new Error("useBackgroundRuns must be used within BackgroundRunsProvider");
  return ctx;
}
