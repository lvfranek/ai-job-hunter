import { describe, expect, it } from "vitest";
import type { KeywordStat, Verdict } from "./keyword-stats";
import {
  buildLibrary,
  dedupeKeywords,
  sameKeywordSet,
  sanitizePacks,
  summarizePack,
} from "./keyword-library";

function stat(keyword: string, verdict: Verdict, goodPerSearch: number | null, searches = 5) {
  return { keyword, verdict, goodPerSearch, searches, jobs: 10 } as KeywordStat;
}

describe("dedupeKeywords", () => {
  it("trims, keeps the first spelling and drops case duplicates", () => {
    expect(dedupeKeywords(["  AI  Engineer ", "ai engineer", "", 3, "KI Entwickler"], 10)).toEqual([
      "AI Engineer",
      "KI Entwickler",
    ]);
  });
});

describe("sanitizePacks", () => {
  it("drops empty packs and caps keywords at five", () => {
    const packs = sanitizePacks([
      { name: " Pack 1 ", keywords: ["a", "b", "c", "d", "e", "f"] },
      { name: "", keywords: ["x"] },
      { name: "Empty", keywords: [] },
      "nope",
    ]);
    expect(packs).toEqual([{ name: "Pack 1", keywords: ["a", "b", "c", "d", "e"] }]);
  });
});

describe("buildLibrary", () => {
  it("lists active first, then best verdict, each keyword once", () => {
    const stats = [
      stat("weak one", "weak", 0.1),
      stat("strong one", "strong", 2),
      stat("ai engineer", "solid", 1),
    ];
    const entries = buildLibrary(["Strong One", "untested"], ["AI Engineer"], stats);
    expect(entries.map((e) => e.keyword)).toEqual([
      "AI Engineer",
      "Strong One",
      "untested",
      "weak one",
    ]);
    expect(entries[0].active).toBe(true);
    expect(entries.find((e) => e.keyword === "untested")?.hasHistory).toBe(false);
  });
});

describe("summarizePack", () => {
  it("averages only rated keywords", () => {
    const stats = [stat("a", "strong", 2), stat("b", "weak", 0.4), stat("c", "new", 5, 1)];
    const summary = summarizePack({ name: "P", keywords: ["A", "b", "c", "d"] }, stats);
    expect(summary.avgGoodPerSearch).toBeCloseTo(1.2);
    expect(summary.counts).toMatchObject({ strong: 1, weak: 1, new: 2 });
  });
});

describe("sameKeywordSet", () => {
  it("ignores order, case and blanks", () => {
    expect(sameKeywordSet(["A", "b", ""], ["B", "a"])).toBe(true);
    expect(sameKeywordSet(["A"], ["A", "B"])).toBe(false);
  });
});
