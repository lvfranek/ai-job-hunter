// What the ⓘ beside "Scrape now" says about the last scrape: when it ran, what
// each board brought in, and — when it broke off — why. Pure, so it's testable.

import { parseDbTimestamp } from "@/lib/db-time";

/** The last finished scrape run, as GET /api/scrape/status returns it. */
export interface LastScrape {
  status: "completed" | "failed";
  endedAt: string | null;
  found: number;
  stored: number;
  portalCounts: Record<string, number>;
  /**
   * scrape_runs.errors: `{ message }` when the whole run failed, or
   * `{ "portal:keyword": reason }` for single searches that failed.
   */
  errors: Record<string, string> | null;
}

export type ScrapeTone = "ok" | "warn" | "error";

export interface ScrapeSummary {
  tone: ScrapeTone;
  /** One short line per fact, first line is the headline. */
  lines: string[];
}

const MAX_SEARCH_ERRORS = 4;
const MAX_REASON = 140;

export function formatAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return "never";
  const minutes = Math.floor((now - parseDbTimestamp(iso).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** A raw error string → something a person can act on. */
export function explainScrapeError(raw: string): string {
  const text = raw.replace(/^(Error:\s*)+/i, "").trim();
  if (/stalled|no progress heartbeat/i.test(text))
    return "The scrape stopped responding (server timeout or restart).";
  const trigger = text.match(/Apify trigger failed:\s*(\d{3})/i);
  if (trigger) {
    const code = trigger[1];
    if (code === "401" || code === "403") return `Apify API key invalid or missing (${code}).`;
    if (code === "402") return "Apify credit used up (402).";
    if (code === "404") return "Apify scraper not found, check its actor ID (404).";
    if (code === "429") return "Apify rate limit reached (429).";
    return `Apify could not start the scraper (${code}).`;
  }
  if (/Apify run timed[- ]out/i.test(text)) return "The Apify run timed out.";
  const run = text.match(/Apify run (failed|aborted)/i);
  if (run) return `The Apify run ${run[1].toLowerCase()}.`;
  return text.length > MAX_REASON ? `${text.slice(0, MAX_REASON - 1)}…` : text;
}

/**
 * Headline, board counts and failure reasons for the last scrape. `startError`
 * is a failure from this session that never became a run (e.g. no API key) —
 * it's the newest thing that happened, so it wins.
 */
export function summarizeScrape(
  last: LastScrape | null,
  startError: string | null = null,
  now = Date.now(),
): ScrapeSummary {
  if (startError) {
    return {
      tone: "error",
      lines: ["Scrape could not start", explainScrapeError(startError)],
    };
  }
  if (!last) return { tone: "ok", lines: ["Not scraped yet"] };

  const ago = formatAgo(last.endedAt, now);
  const counts = Object.entries(last.portalCounts ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([portal, n]) => `${capitalize(portal)} ${n}`);
  const errors = last.errors ?? {};

  if (last.status === "failed") {
    const reason = errors.message ?? Object.values(errors)[0] ?? "No reason was recorded.";
    return {
      tone: "error",
      lines: [`Last scrape aborted · ${ago}`, explainScrapeError(reason)],
    };
  }

  const searchErrors = Object.entries(errors).filter(([key]) => key !== "message");
  const lines = [`Last scraped: ${ago}`];
  if (counts.length > 0) lines.push(counts.join(", "));
  lines.push(`${last.found} found, ${last.stored} new`);

  if (searchErrors.length === 0) return { tone: "ok", lines };

  // Every search failing is an abort in all but name.
  const allFailed = last.found === 0;
  lines[0] = allFailed ? `Last scrape aborted · ${ago}` : lines[0];
  lines.push(
    allFailed
      ? "Every search failed:"
      : `${searchErrors.length} search${searchErrors.length === 1 ? "" : "es"} failed:`,
  );
  for (const [key, reason] of searchErrors.slice(0, MAX_SEARCH_ERRORS)) {
    const [portal, ...keyword] = key.split(":");
    lines.push(`${capitalize(portal)} "${keyword.join(":")}": ${explainScrapeError(reason)}`);
  }
  if (searchErrors.length > MAX_SEARCH_ERRORS)
    lines.push(`… and ${searchErrors.length - MAX_SEARCH_ERRORS} more`);
  return { tone: allFailed ? "error" : "warn", lines };
}
