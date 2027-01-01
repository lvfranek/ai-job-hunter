// The daily automation (Scraping Settings → Automation). Pure, so it's testable:
// checking what gets saved, when a run is due, its steps and the message after it.
// The run itself is in automation-run.ts.

import { dedupeKeywords, type KeywordPack } from "@/lib/keyword-library";
import { KEYWORD_SLOTS } from "@/lib/keyword-stats";

export const MAX_PACKS_PER_DAY = 4;
export const MAX_AGE_DAYS = 30;
/** One call scores for about 4 minutes; this many per profile and day at most. */
export const MAX_SCORE_ROUNDS = 5;
/** A run may start and work this long after its start time (also in migration 044). */
export const RUN_WINDOW_MINUTES = 180;

export interface AutomationSettings {
  enabled: boolean;
  /** "HH:MM" in Germany. */
  run_time: string;
  /** Job profiles to run; empty = all of them. */
  profile_ids: string[];
  packs_per_day: number;
  max_age_days: number;
  telegram_enabled: boolean;
}

export const DEFAULT_AUTOMATION: AutomationSettings = {
  enabled: false,
  run_time: "03:00",
  profile_ids: [],
  packs_per_day: 2,
  max_age_days: 3,
  telegram_enabled: true,
};

export interface AutomationRun {
  run_date: string; // YYYY-MM-DD
  status: "running" | "completed" | "failed";
  jobs_stored: number;
  jobs_scored: number;
  good_jobs: number;
  errors: string[];
  ended_at: string | null;
}

export interface AutomationProfile {
  id: string;
  name: string;
  /** Job boards that are switched on for this profile. */
  boards: number;
  /** In the order they're up next. */
  packs: KeywordPack[];
}

export interface AutomationData {
  /** False until migration 043 is applied. */
  ready: boolean;
  settings: AutomationSettings;
  profiles: AutomationProfile[];
  lastRun: AutomationRun | null;
}

function whole(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? Math.round(value) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function sanitizeAutomation(raw: unknown): AutomationSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_AUTOMATION;
  return {
    enabled: r.enabled === true,
    run_time:
      typeof r.run_time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(r.run_time)
        ? r.run_time
        : d.run_time,
    profile_ids: Array.isArray(r.profile_ids)
      ? [...new Set(r.profile_ids.filter((id): id is string => typeof id === "string"))]
      : [],
    packs_per_day: whole(r.packs_per_day, 1, MAX_PACKS_PER_DAY, d.packs_per_day),
    max_age_days: whole(r.max_age_days, 1, MAX_AGE_DAYS, d.max_age_days),
    telegram_enabled: r.telegram_enabled !== false,
  };
}

export interface PackHistory {
  run_date: string;
  packs: Record<string, string[]>;
}

/**
 * A profile's packs in the order they're up: never used first, then the ones
 * longest not used. Without packs, the keywords in the search fields stand in.
 */
export function packQueue(
  profileId: string,
  packs: KeywordPack[],
  activeKeywords: string[],
  history: PackHistory[],
): KeywordPack[] {
  if (packs.length === 0) {
    const keywords = dedupeKeywords(activeKeywords, KEYWORD_SLOTS);
    return keywords.length ? [{ name: "Current keywords", keywords }] : [];
  }
  const lastUsed = (name: string) =>
    history.reduce(
      (latest, run) =>
        run.packs?.[profileId]?.includes(name) && run.run_date > latest ? run.run_date : latest,
      "",
    );
  return packs
    .map((pack) => ({ pack, last: lastUsed(pack.name) }))
    .sort((a, b) => a.last.localeCompare(b.last)) // stable: ties keep the saved order
    .map(({ pack }) => pack);
}

/** The profiles a run covers. */
export function activeProfiles<T extends { id: string }>(
  profiles: T[],
  settings: Pick<AutomationSettings, "profile_ids">,
): T[] {
  const chosen = profiles.filter((p) => settings.profile_ids.includes(p.id));
  return chosen.length ? chosen : profiles;
}

/** Searches per day — each one is a billed Apify run. */
export function searchesPerDay(
  profiles: AutomationProfile[],
  settings: Pick<AutomationSettings, "profile_ids" | "packs_per_day">,
): number {
  return activeProfiles(profiles, settings).reduce(
    (sum, p) =>
      sum +
      p.boards *
        p.packs.slice(0, settings.packs_per_day).reduce((n, pack) => n + pack.keywords.length, 0),
    0,
  );
}

/**
 * The day a run belongs to ("YYYY-MM-DD") while its window is open, otherwise null.
 * German time, so 03:00 stays 03:00 in summer and winter.
 */
export function runSlot(now: Date, runTime: string): string | null {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Berlin",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  const [hour, minute] = runTime.split(":").map(Number);
  let elapsed = Number(parts.hour) * 60 + Number(parts.minute) - (hour * 60 + minute);
  const day = new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day));
  if (elapsed < 0) {
    // Started yesterday evening and now past midnight.
    elapsed += 24 * 60;
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return elapsed < RUN_WINDOW_MINUTES ? day.toISOString().slice(0, 10) : null;
}

export type AutomationStep =
  | { type: "scrape"; profileId: string; profile: string; pack: string; keywords: string[] }
  | { type: "score"; profileId: string; profile: string };

/** All scrapes first, then scoring — each step fits into one call. */
export function planSteps(
  profiles: AutomationProfile[],
  settings: Pick<AutomationSettings, "profile_ids" | "packs_per_day">,
): AutomationStep[] {
  const chosen = activeProfiles(profiles, settings).filter((p) => p.packs.length > 0);
  return [
    ...chosen.flatMap((p) =>
      p.packs.slice(0, settings.packs_per_day).map((pack) => ({
        type: "scrape" as const,
        profileId: p.id,
        profile: p.name,
        pack: pack.name,
        keywords: pack.keywords,
      })),
    ),
    ...chosen.map((p) => ({ type: "score" as const, profileId: p.id, profile: p.name })),
  ];
}

export interface GoodJob {
  profile: string;
  title: string;
  /** "remote" | "hybrid" | "onsite", as read from the posting. */
  work: string | null;
}

const MESSAGE_JOBS = 15; // per profile; Telegram allows 4096 characters

/** The Telegram message after a run (German, unlike the interface). */
export function automationMessage(jobs: GoodJob[], failedSteps: number): string {
  const label: Record<string, string> = { remote: "Remote", hybrid: "Hybrid", onsite: "Vor Ort" };
  const lines = [
    jobs.length === 0
      ? "Heute keine neuen guten Jobs"
      : jobs.length === 1
        ? "1 neuer guter Job"
        : `${jobs.length} neue gute Jobs`,
  ];
  for (const profile of new Set(jobs.map((j) => j.profile))) {
    const own = jobs.filter((j) => j.profile === profile);
    lines.push("", `${profile} (${own.length})`);
    for (const { title, work } of own.slice(0, MESSAGE_JOBS)) {
      lines.push(`• ${title.slice(0, 100)} – ${label[work ?? ""] ?? "unklar"}`);
    }
    if (own.length > MESSAGE_JOBS) lines.push(`• und ${own.length - MESSAGE_JOBS} weitere`);
  }
  if (failedSteps > 0) lines.push("", `${failedSteps} Schritt(e) fehlgeschlagen, siehe Settings`);
  return lines.join("\n").slice(0, 4000);
}
