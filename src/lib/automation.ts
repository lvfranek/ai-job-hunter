// The daily automation (Scraping Settings → Automation). Pure, so it's testable:
// checking what gets saved, and which keyword packs are next. The run itself is
// a script outside this app that reads GET /api/cron/automation.

import { dedupeKeywords, type KeywordPack } from "@/lib/keyword-library";
import { KEYWORD_SLOTS } from "@/lib/keyword-stats";

export const MAX_PACKS_PER_DAY = 4;
export const MAX_APPLICATIONS = 20;
export const MAX_AGE_DAYS = 30;

export interface AutomationSettings {
  enabled: boolean;
  /** "HH:MM", local time of the computer that runs the script. */
  run_time: string;
  /** Job profiles to run; empty = all of them. */
  profile_ids: string[];
  packs_per_day: number;
  max_age_days: number;
  /** Per job profile and day. */
  max_applications: number;
  telegram_enabled: boolean;
}

export const DEFAULT_AUTOMATION: AutomationSettings = {
  enabled: false,
  run_time: "03:00",
  profile_ids: [],
  packs_per_day: 2,
  max_age_days: 3,
  max_applications: 5,
  telegram_enabled: true,
};

export interface AutomationApplication {
  profile: string;
  title: string;
  company: string;
  /** "remote" | "hybrid" | "onsite", as read from the posting. */
  work: string | null;
}

export interface AutomationRun {
  run_date: string; // YYYY-MM-DD
  status: "running" | "completed" | "failed";
  step: string | null;
  jobs_stored: number;
  jobs_scored: number;
  applications: AutomationApplication[];
  error: string | null;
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
    max_applications: whole(r.max_applications, 0, MAX_APPLICATIONS, d.max_applications),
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
