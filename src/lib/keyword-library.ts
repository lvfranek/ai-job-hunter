// The keyword library and keyword packs on the Scraping Settings page. Pure, so
// it's testable: sanitizing what gets stored, and rating keywords and packs
// with the verdicts from keyword-stats.ts.

import {
  KEYWORD_SLOTS,
  normalizeKeyword,
  type KeywordStat,
  type Verdict,
} from "@/lib/keyword-stats";

export const MAX_LIBRARY = 200;
export const MAX_PACKS = 30;
export const MAX_PACK_NAME = 40;

export interface KeywordPack {
  name: string;
  keywords: string[];
}

export interface KeywordLibraryData {
  /** False until migration 041 is applied. */
  ready: boolean;
  library: string[];
  packs: KeywordPack[];
}

/** Trimmed, single-spaced, first spelling wins, compared case-insensitively. */
export function dedupeKeywords(list: unknown, max: number): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const keyword = raw.trim().replace(/\s+/g, " ");
    const key = normalizeKeyword(keyword);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(keyword);
    if (out.length >= max) break;
  }
  return out;
}

export function sanitizePacks(list: unknown): KeywordPack[] {
  if (!Array.isArray(list)) return [];
  const out: KeywordPack[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const { name, keywords } = raw as { name?: unknown; keywords?: unknown };
    const cleanName = typeof name === "string" ? name.trim().slice(0, MAX_PACK_NAME) : "";
    const cleanKeywords = dedupeKeywords(keywords, KEYWORD_SLOTS);
    if (!cleanName || cleanKeywords.length === 0) continue;
    out.push({ name: cleanName, keywords: cleanKeywords });
    if (out.length >= MAX_PACKS) break;
  }
  return out;
}

/** Same keywords, any order or spelling. */
export function sameKeywordSet(a: string[], b: string[]): boolean {
  const norm = (list: string[]) => [...new Set(list.map(normalizeKeyword).filter(Boolean))].sort();
  const x = norm(a);
  const y = norm(b);
  return x.length === y.length && x.every((k, i) => k === y[i]);
}

// Best first: what's worth swapping in sits at the top.
const VERDICT_ORDER: Record<Verdict, number> = {
  strong: 0,
  solid: 1,
  new: 2,
  redundant: 3,
  weak: 4,
};

export interface LibraryEntry {
  keyword: string;
  /** Null when it was never searched. */
  stat: KeywordStat | null;
  active: boolean;
  /** Has scrape history — stays listed, since its statistics belong to it. */
  hasHistory: boolean;
}

/**
 * Everything to list: the stored library, the keywords in the fields right now
 * and every keyword with scrape history — once each, best first.
 */
export function buildLibrary(
  library: string[],
  active: string[],
  stats: KeywordStat[],
): LibraryEntry[] {
  const statByKey = new Map(stats.map((s) => [normalizeKeyword(s.keyword), s]));
  const activeKeys = new Set(active.map(normalizeKeyword).filter(Boolean));
  const names = dedupeKeywords([...active, ...library, ...stats.map((s) => s.keyword)], 10_000);
  return names
    .map((keyword) => {
      const stat = statByKey.get(normalizeKeyword(keyword)) ?? null;
      return {
        keyword,
        stat,
        active: activeKeys.has(normalizeKeyword(keyword)),
        hasHistory: (stat?.searches ?? 0) > 0,
      };
    })
    .sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        VERDICT_ORDER[a.stat?.verdict ?? "new"] - VERDICT_ORDER[b.stat?.verdict ?? "new"] ||
        (b.stat?.goodPerSearch ?? -1) - (a.stat?.goodPerSearch ?? -1) ||
        a.keyword.localeCompare(b.keyword),
    );
}

export interface PackSummary {
  /** Average good matches per search over the keywords with enough data. */
  avgGoodPerSearch: number | null;
  counts: Record<Verdict, number>;
}

export function summarizePack(pack: KeywordPack, stats: KeywordStat[]): PackSummary {
  const statByKey = new Map(stats.map((s) => [normalizeKeyword(s.keyword), s]));
  const counts: Record<Verdict, number> = { strong: 0, solid: 0, weak: 0, redundant: 0, new: 0 };
  const rated: number[] = [];
  for (const keyword of pack.keywords) {
    const stat = statByKey.get(normalizeKeyword(keyword));
    const verdict = stat?.verdict ?? "new";
    counts[verdict]++;
    if (verdict !== "new" && stat?.goodPerSearch != null) rated.push(stat.goodPerSearch);
  }
  return {
    avgGoodPerSearch: rated.length ? rated.reduce((a, b) => a + b, 0) / rated.length : null,
    counts,
  };
}
