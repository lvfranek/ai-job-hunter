import type { Chance, Requirement } from "@/lib/chance";

/** Webhook notifications fire for Good+ or for Very good only. */
export type NotificationChance = Extract<Chance, "good" | "very_good">;

// Candidate data for the cover-letter generator only — NOT used by AI scoring.
// The scorer reads Preferences instead.
export interface Profile {
  id: string;
  user_id: string;
  profile_id: string; // the job profile it belongs to
  // Personal
  name: string | null;
  email: string | null;
  phone: string | null;
  location: string | null; // used as the "ZIP City" line in the cover letter header
  street_address: string | null;
  // Cover letter content
  personal_story: string | null; // opening hook, adapted per job by the AI
  key_achievements: string[]; // AI picks the most relevant ones per job
  motivation: string | null;
  created_at: string;
  updated_at: string;
}

export interface Preferences {
  id: string;
  user_id: string;
  profile_id: string; // the job profile it belongs to
  // What they bring — the ONLY source the AI checks a posting's must-haves and
  // tasks against: anything not listed, they can't do. Chips on the page,
  // stored comma-separated.
  own_skills: string; // strong: tools, experience, degrees, licences (counts as met)
  basic_skills: string; // basics (count as partly met)
  spoken_languages: string; // e.g. "German native, English C1"
  // Experience — applied in code (scoring-rules.ts), never left to the model.
  // Years in the kind of work they're looking for — what a posting's required
  // years are compared with.
  relevant_experience_years: number | null;
  // none | ausbildung | bachelor | master; null = not stated, degrees aren't checked.
  highest_degree: string | null;
  level: string; // junior | mid | senior, picked by hand
  dealbreakers: string; // free text: what they never want — a match makes the job Low
  // Where.
  remote_ok: boolean; // fully remote jobs are fine
  hybrid_ok: boolean; // jobs with fixed office days are fine (within work_locations, if any)
  onsite_ok: boolean; // fully on-site jobs are fine (within work_locations, if any)
  // ISO code of the country they live in (DE, AT, CH); remote jobs limited to
  // another country are Low. null = not checked.
  remote_country: string | null;
  // Cities they'd commute to for hybrid or on-site work, each with its own
  // radius. Never applied to remote jobs; empty = any place.
  work_locations: WorkLocation[];
  // Contract forms NOT accepted (freelance | ausbildung | studium | werkstudent |
  // praktikum). The page shows the inverse, as the forms you accept.
  excluded_employment_types: string[];
  work_time_models: string[]; // accepted: vollzeit | teilzeit | minijob
  created_at: string;
  updated_at: string;
}

export interface WorkLocation {
  place: string; // a place name as resolved on save, e.g. "Hamburg", "Wien (AT)"
  radius_km: number;
}

export interface Settings {
  id: string;
  user_id: string;
  profile_id: string; // the job profile it belongs to
  scraper_search_keywords: string[];
  scraper_location: string;
  scraper_max_posting_age_days: number;
  scraper_results_per_scan: number;
  remote_only: boolean; // query the scraper for remote-only jobs at the source, where supported
  portal_toggles: Record<string, boolean>;
  notification_min_chance: NotificationChance; // lowest tier that triggers a webhook notification
  created_at: string;
  updated_at: string;
}

export interface DbJob {
  id: string;
  user_id: string;
  profile_id: string; // the job profile it belongs to
  url: string | null; // null only for manual applications entered without a link
  title: string;
  company: string;
  description: string | null;
  platform: string; // a job board, or MANUAL_PLATFORM for applications added by hand
  status: string | null;
  applied_at: string | null; // YYYY-MM-DD
  salary: string | null;
  posted_date: string | null;
  // Where the job board says the job is — raw, resolved to points when scoring.
  location: string | null;
  postal_code: string | null;
  country_code: string | null;
  latitude: number | null;
  longitude: number | null;
  // What the scorer's first step read out of the posting (ai/job-scorer.ts),
  // kept so a change of preferences doesn't read every posting again.
  facts?: unknown;
  facts_version?: number;
  created_at: string;
}

export interface JobMatch {
  id: string;
  job_id: string;
  user_id: string;
  profile_id: string; // same as the job's
  // Null only on rows scored before the chance tiers (SCORING_VERSION < 2).
  chance: Chance | null;
  // The posting's must-haves and whether the candidate covers each one.
  requirements: Requirement[];
  // Every cap that held the tier down, as short phrases ("Asks 3 yrs, you have 1 – at most Fair").
  downgrades: string[];
  // Nearest of the job's places and its distance from the closest of the
  // candidate's cities; null when the distance rule didn't apply (remote, no data).
  distance_km: number | null;
  work_location: string | null;
  // remote | hybrid | onsite as the scorer confirmed it; null when the posting doesn't say.
  work_arrangement: "remote" | "hybrid" | "onsite" | null;
  reasoning: string | null;
  // Set only when a hard rule made the job Low ("Hybrid with office days – you
  // only want 100% remote"). Null means a Low tier is just a weak match.
  blocker: string | null;
  stale_at: string | null;
  scoring_version: number; // SCORING_VERSION that produced this row — older means re-score
  notified_at: string | null;
  created_at: string;
}

export interface ScrapeRun {
  id: string;
  user_id: string;
  status: "running" | "completed" | "failed";
  started_at: string;
  ended_at: string | null;
  total_scraped: number;
  passed_prefilter: number;
  duplicates_found: number;
  scored: number;
  portal_counts: Record<string, number>;
  errors: Record<string, string> | null;
  created_at: string;
}

export interface ScoreRun {
  id: string;
  user_id: string;
  status: "running" | "completed" | "failed" | "cancelled";
  total: number;
  scored: number; // jobs that actually got a match row
  failed: number; // jobs the run could not score — they stay "needs scoring"
  total_chunks: number;
  completed_chunks: number;
  model: string | null; // which OpenRouter model ran, for the live detail line
  started_at: string;
  ended_at: string | null;
  errors: Record<string, string> | null;
}

// PostgREST embeds job_matches as a single nullable object, not an array,
// because job_matches.job_id is UNIQUE (one match per job).
export type JobWithMatch = DbJob & {
  job_matches: JobMatch | null;
};
