"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  CircleNotch,
  Lightning,
  Sparkle,
  Trash,
  Warning,
  X,
} from "@phosphor-icons/react";
import type { Job, JobStatus } from "@/lib/mock-data";
import { ScoreDetailsTip } from "@/components/ScoreDetailsTip";
import type { ScoreOptions } from "@/lib/rescore";
import {
  chanceCounts,
  DEFAULT_FILTERS,
  filterJobs,
  parseFilters,
  sortJobs,
  workplaceCounts,
  type Filters,
} from "@/lib/job-filters";
import { useStoredValue } from "@/lib/use-stored-value";
import { JOB_ROW_COLUMNS, JobCard } from "@/components/JobCard";
import { ActiveFilters, FilterMenu, SortSelect } from "@/components/JobFilters";
import { AgentStatus } from "@/components/AgentStatus";
import { CoverLetterModal } from "@/components/CoverLetterModal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ScoreDialog } from "@/components/ScoreDialog";
import { Toast } from "@/components/Toast";
import { useBackgroundRuns } from "@/lib/background-runs";
import {
  buttonDanger,
  buttonPrimary,
  buttonSecondary,
  iconButton,
  inputClass,
} from "@/components/controls";

const PAGE_SIZE = 25;

// Filter choices are remembered per browser (see job-filters.ts).
const FILTERS_KEY = "job-filters:v1";

// Long titles would push the Undo button off small screens.
const shortTitle = (title: string) => (title.length > 40 ? `${title.slice(0, 39)}…` : title);

type ToastState = { message: string; action?: { label: string; onClick: () => void } };

export function JobResults({
  jobs,
  loading = false,
  lastScraped,
  onRefresh,
  onStatusChange,
}: {
  jobs: Job[];
  /** First load still running: show placeholder rows, not the empty state. */
  loading?: boolean;
  lastScraped: string;
  onRefresh: () => void;
  onStatusChange: (jobId: string, status: JobStatus | null) => void;
}) {
  const [filters, setFilters] = useStoredValue(FILTERS_KEY, DEFAULT_FILTERS, parseFilters);
  const [page, setPage] = useState(1);
  const updateFilters = (changes: Partial<Filters>) => {
    setFilters({ ...filters, ...changes });
    setPage(1);
  };
  // Clears what narrows the list; the chosen sort order stays.
  const resetFilters = () => updateFilters({ ...DEFAULT_FILTERS, sort: filters.sort });
  // Scrape and scoring runs are owned by the app-wide provider, not this
  // component, so they keep going (and keep reporting) across page changes.
  // scoreStatus is the always-on line next to the Adjust-score button: what the
  // run is doing right now, then how it ended.
  const {
    isScraping,
    scrapeProgress: progress,
    lastPortalCounts,
    startScrape,
    isScoring,
    scoreStatus,
    scoreDetails,
    scoreReport,
    dismissScoreReport,
    startScore,
    cancelScore,
    isCancellingScore,
  } = useBackgroundRuns();
  // Set when "Scrape Now" is clicked — holds the run/job estimate for the
  // confirm dialog; scraping starts only once the user confirms.
  const [scrapeConfirm, setScrapeConfirm] = useState<{ runs: number; maxJobs: number } | null>(
    null,
  );
  const [reportOpen, setReportOpen] = useState(false);
  const [scoreDialogOpen, setScoreDialogOpen] = useState(false);
  const [coverLetterJob, setCoverLetterJob] = useState<Job | null>(null);
  const [pruneDays, setPruneDays] = useState(30);
  const [confirmingPrune, setConfirmingPrune] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  // The ⋯ overflow menu holds the rarely used "remove old posts" action.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    function close() {
      setMenuOpen(false);
      setConfirmingPrune(false);
    }
    function onPointerDown(e: MouseEvent) {
      if (!menuRef.current?.contains(e.target as Node)) close();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  function closeMenu() {
    setMenuOpen(false);
    setConfirmingPrune(false);
  }

  const oldJobCount = useMemo(
    () => jobs.filter((job) => job.daysAgo >= pruneDays).length,
    [jobs, pruneDays],
  );

  useEffect(() => {
    if (!toast) return;
    // Long enough to reach an Undo button; a plain confirmation goes sooner.
    const t = setTimeout(() => setToast(null), toast.action ? 6000 : 3000);
    return () => clearTimeout(t);
  }, [toast]);

  // Every status change goes through here — the card's select and its
  // one-click hide button alike — so hiding a job always offers Undo.
  function changeStatus(jobId: string, status: JobStatus | null) {
    const job = jobs.find((j) => j.id === jobId);
    const previous = job?.status ?? null;
    onStatusChange(jobId, status);
    if (job && status === "not_interested" && previous !== "not_interested") {
      setToast({
        message: `${filters.showHidden ? "Marked as not interested" : "Hidden"}: ${shortTitle(job.title)}`,
        action: {
          label: "Undo",
          onClick: () => {
            onStatusChange(jobId, previous);
            setToast(null);
          },
        },
      });
    }
  }

  async function handlePrune() {
    setPruning(true);
    try {
      const res = await fetch(`/api/jobs?olderThanDays=${pruneDays}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to remove old jobs");
      const n = data.deleted ?? 0;
      setToast({
        message:
          n === 0
            ? "No jobs older than that"
            : `Removed ${n} job${n === 1 ? "" : "s"} older than ${pruneDays} days`,
      });
      onRefresh();
    } catch (error) {
      console.error("Prune failed:", error);
      setToast({ message: "Failed to remove old jobs" });
    } finally {
      setPruning(false);
      closeMenu();
    }
  }

  // "Needs scoring" covers both never-scored jobs and ones whose score went
  // stale (preferences changed) — one button handles both.
  const needsScoreCount = jobs.filter((job) => !job.isScored || job.isStale).length;

  // Scoring always goes through the dialog: pick the jobs, then confirm twice —
  // every scored job costs AI credits.
  function handleStartScore(options: ScoreOptions) {
    setScoreDialogOpen(false);
    setReportOpen(false);
    startScore(options);
  }

  const hiddenCount = jobs.filter((job) => job.status === "not_interested").length;
  const sorted = useMemo(() => sortJobs(filterJobs(jobs, filters), filters.sort), [jobs, filters]);
  const counts = useMemo(
    () => ({ chance: chanceCounts(jobs, filters), workplace: workplaceCounts(jobs, filters) }),
    [jobs, filters],
  );
  // Everything still in play — the "of N" in "Showing 12 of 40 jobs".
  const total = jobs.length - (filters.showHidden ? 0 : hiddenCount);

  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const paged = sorted.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  // "Scrape Now" now fans out to one Apify run per keyword per board — show what
  // that costs (run count + max jobs) before firing it.
  async function requestScrape() {
    try {
      const res = await fetch("/api/settings");
      const s = await res.json();
      const keywords = ((s.scraper_search_keywords as string[]) ?? []).filter(
        (k) => k && k.trim(),
      ).length;
      const boards = Object.values(s.portal_toggles ?? {}).filter(Boolean).length;
      const perSearch = Number(s.scraper_results_per_scan) || 0;
      const runs = keywords * boards;
      setScrapeConfirm({ runs, maxJobs: runs * perSearch });
    } catch {
      setScrapeConfirm({ runs: 0, maxJobs: 0 }); // still let them confirm; the API validates
    }
  }

  return (
    <div className="rounded-xl border border-border bg-surface">
      <Toast message={toast?.message ?? null} action={toast?.action} />
      <div className="grid grid-cols-2 gap-2 border-b border-border px-4 py-3 sm:flex sm:flex-wrap sm:items-center">
        {/* Mobile: a grid — two equal buttons, then the status line with the trash
            button at its right end. Desktop: one row with the trash pushed right.
            The filters have their own bar below. */}
        <button
          type="button"
          onClick={requestScrape}
          disabled={isScraping}
          className={buttonPrimary}
        >
          <Lightning size={14} weight="fill" />
          {isScraping ? "Scraping…" : "Scrape now"}
        </button>
        <button
          type="button"
          onClick={() => setScoreDialogOpen(true)}
          disabled={isScraping || isScoring || jobs.length === 0}
          className={buttonSecondary}
        >
          <Sparkle size={14} weight="fill" />
          {isScoring ? (
            // The run's progress lives in the button itself while it runs.
            <span className="tabular-nums">{scoreStatus ?? "Starting…"}</span>
          ) : needsScoreCount > 0 ? (
            <>
              {/* Shorter label on very narrow phones so it stays on one line. */}
              <span className="max-[520px]:hidden">Adjust score ({needsScoreCount})</span>
              <span className="hidden max-[520px]:inline">Adjust ({needsScoreCount})</span>
            </>
          ) : (
            <>
              <span className="max-[520px]:hidden">Rescore jobs</span>
              <span className="hidden max-[520px]:inline">Rescore</span>
            </>
          )}
        </button>

        <div
          className={`col-span-2 col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 self-center sm:ml-1 sm:pr-0 ${
            jobs.length > 0 ? "pr-11" : ""
          }`}
        >
          {(isScoring || scoreStatus) && (
            <>
              {/* While running, the progress is in the button; after, how it ended. */}
              {isScoring ? (
                <ScoreDetailsTip details={scoreDetails} />
              ) : (
                <span className="max-w-88 text-[12px] tabular-nums text-text-faint">
                  {scoreStatus}
                </span>
              )}
              {isScoring && (
                <button
                  type="button"
                  onClick={cancelScore}
                  disabled={isCancellingScore}
                  aria-label={isCancellingScore ? "Cancelling scoring" : "Cancel scoring"}
                  title="Cancel scoring — finished jobs keep their scores"
                  className={buttonDanger}
                >
                  {isCancellingScore ? (
                    <>
                      <CircleNotch size={14} weight="bold" className="animate-spin" />
                      Cancelling…
                    </>
                  ) : (
                    <>
                      <X size={14} weight="bold" />
                      Cancel
                    </>
                  )}
                </button>
              )}
            </>
          )}
          {isScraping ? (
            <AgentStatus
              status={{
                state: "scraping",
                action: "Scraping job boards",
                detail:
                  progress.totalRuns > 0
                    ? `Board ${progress.completedRuns}/${progress.totalRuns} · ${progress.found} found`
                    : `${progress.found} found`,
              }}
            />
          ) : (
            <span className="text-[12px] text-text-faint">
              Last scraped: {lastScraped}
              {lastPortalCounts && Object.keys(lastPortalCounts).length > 0 && (
                <>
                  {" "}
                  (
                  {Object.entries(lastPortalCounts)
                    .map(
                      ([portal, count]) => `${portal[0].toUpperCase()}${portal.slice(1)} ${count}`,
                    )
                    .join(", ")}
                  )
                </>
              )}
            </span>
          )}
        </div>

        <div className="contents sm:ml-auto sm:flex sm:items-center sm:gap-2">
          {jobs.length > 0 && (
            <div className="col-span-2 row-start-3 grid grid-cols-2 gap-2 sm:flex sm:items-center">
              <SortSelect value={filters.sort} onChange={(sort) => updateFilters({ sort })} />
              <FilterMenu
                filters={filters}
                onChange={updateFilters}
                onReset={resetFilters}
                chanceCounts={counts.chance}
                workplaceCounts={counts.workplace}
                hiddenCount={hiddenCount}
                shown={sorted.length}
              />
            </div>
          )}
          {jobs.length > 0 && (
            <div
              ref={menuRef}
              className="relative z-10 col-start-2 row-start-2 self-center justify-self-end"
            >
              <button
                type="button"
                onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}
                aria-label="Remove old jobs"
                aria-haspopup="true"
                aria-expanded={menuOpen}
                className={iconButton}
              >
                <Trash size={16} weight="bold" />
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-full z-30 mt-2 w-64 rounded-2xl border border-border bg-surface p-3">
                  {confirmingPrune ? (
                    <>
                      <p className="text-[13px] text-text-muted">
                        Remove {oldJobCount} job{oldJobCount === 1 ? "" : "s"} older than{" "}
                        {pruneDays} days? This can&apos;t be undone.
                      </p>
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={handlePrune}
                          disabled={pruning}
                          className={buttonDanger}
                        >
                          {pruning ? "Removing…" : "Remove"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingPrune(false)}
                          disabled={pruning}
                          className={buttonSecondary}
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <label
                        htmlFor="prune-days"
                        className="block text-[12px] font-medium text-text-muted"
                      >
                        Remove posts older than
                      </label>
                      <div className="mt-1.5 flex items-center gap-2">
                        <input
                          id="prune-days"
                          type="number"
                          min={1}
                          value={pruneDays || ""}
                          onChange={(e) =>
                            setPruneDays(Math.max(1, Math.floor(Number(e.target.value) || 0)))
                          }
                          className={`${inputClass} w-20`}
                        />
                        <span className="text-[13px] text-text-muted">days</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setConfirmingPrune(true)}
                        className={`${buttonSecondary} mt-3 w-full`}
                      >
                        <Trash size={14} weight="bold" />
                        Remove old jobs{oldJobCount > 0 ? ` (${oldJobCount})` : ""}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <ActiveFilters
        filters={filters}
        onChange={updateFilters}
        onReset={resetFilters}
        shown={sorted.length}
        total={total}
      />

      {scoreReport && scoreReport.total > 0 && (
        <div className="border-b border-border px-4 py-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className={scoreReport.failed > 0 ? "text-amber-800" : "text-emerald-700"}>
              {scoreReport.failed > 0 ? (
                <>
                  <Warning size={12} weight="fill" className="mr-1 inline align-[-1px]" />
                  {scoreReport.scored}/{scoreReport.total} scored · {scoreReport.failed} could not
                  be scored
                </>
              ) : (
                <>All {scoreReport.scored} jobs scored</>
              )}
            </span>
            {scoreReport.failed > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setReportOpen((o) => !o)}
                  className="rounded-md px-1.5 py-0.5 text-[12px] font-medium text-text-muted underline-offset-2 transition-colors hover:text-text hover:underline"
                >
                  {reportOpen ? "Hide details" : "Show details"}
                </button>
                <span className="text-text-faint">
                  Unscored jobs stay in the queue — click Adjust score again to retry them.
                </span>
              </>
            )}
            <button
              type="button"
              onClick={dismissScoreReport}
              aria-label="Dismiss scoring report"
              className="ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-text-faint transition-colors hover:text-text"
            >
              <X size={12} weight="bold" />
            </button>
          </div>
          {reportOpen && Object.keys(scoreReport.errorSummary).length > 0 && (
            <ul className="mt-2 space-y-1 border-t border-border pt-2">
              {Object.entries(scoreReport.errorSummary).map(([message, count]) => (
                <li key={message} className="text-[12px] text-text-muted">
                  <span className="tabular-nums text-text-faint">{count}×</span> {message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {loading && jobs.length === 0 ? (
        <JobListLoading />
      ) : jobs.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 px-6 py-20 text-center">
          <Briefcase size={28} weight="regular" className="text-text-faint" />
          <p className="text-[14px] text-text-muted">Click &quot;Scrape Now&quot; to find jobs.</p>
        </div>
      ) : (
        <>
          <div
            aria-hidden="true"
            className={`hidden gap-3 border-b border-border px-4 py-2 text-[12px] text-text-faint xl:grid ${JOB_ROW_COLUMNS}`}
          >
            <span>Job</span>
            <span>Chance</span>
            <span>Workplace</span>
            <span>Location</span>
            <span>Must-haves</span>
            <span>Posted</span>
            <span>Status</span>
            <span />
          </div>
          <div className="divide-y divide-border">
            {paged.map((job) => (
              <JobCard
                key={job.id}
                job={job}
                onGenerateCoverLetter={setCoverLetterJob}
                onStatusChange={changeStatus}
              />
            ))}
          </div>

          {pageCount > 1 && (
            <div className="flex items-center justify-between border-t border-border px-4 py-3">
              <span className="text-[12px] text-text-faint">
                {sorted.length} jobs · page {currentPage} of {pageCount}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  aria-label="Previous page"
                  className={iconButton}
                >
                  <ArrowLeft size={14} weight="bold" />
                </button>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                  disabled={currentPage === pageCount}
                  aria-label="Next page"
                  className={iconButton}
                >
                  <ArrowRight size={14} weight="bold" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {coverLetterJob && (
        <CoverLetterModal job={coverLetterJob} onClose={() => setCoverLetterJob(null)} />
      )}

      {scoreDialogOpen && (
        <ScoreDialog
          jobs={jobs}
          onClose={() => setScoreDialogOpen(false)}
          onConfirm={handleStartScore}
        />
      )}

      <ConfirmDialog
        open={scrapeConfirm !== null}
        title="Start scraping?"
        message={
          scrapeConfirm && scrapeConfirm.runs > 0
            ? `This runs ${scrapeConfirm.runs} search${scrapeConfirm.runs === 1 ? "" : "es"} ` +
              `(one per keyword per board) and fetches up to ~${scrapeConfirm.maxJobs} jobs. ` +
              `Lower "Results per search" in Settings to fetch fewer.`
            : "This starts a scrape across your active job boards and keywords."
        }
        confirmLabel="Scrape now"
        cancelLabel="Cancel"
        tone="default"
        onConfirm={() => {
          setScrapeConfirm(null);
          startScrape();
        }}
        onCancel={() => setScrapeConfirm(null)}
      />
    </div>
  );
}

// Shown while the first load runs, in place of the empty state.
function JobListLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center justify-center gap-3 px-6 py-20 text-center"
    >
      <CircleNotch size={32} weight="bold" className="animate-spin text-text" />
      <p className="text-[14px] font-medium text-text">Loading jobs…</p>
      <p className="text-[12px] text-text-faint">This can take a few seconds</p>
    </div>
  );
}
