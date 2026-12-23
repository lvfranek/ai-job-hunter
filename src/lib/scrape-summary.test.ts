import { describe, expect, it } from "vitest";
import { explainScrapeError, summarizeScrape, type LastScrape } from "./scrape-summary";

const base: LastScrape = {
  status: "completed",
  endedAt: new Date(Date.now() - 8 * 3600_000).toISOString(),
  found: 551,
  stored: 40,
  portalCounts: { xing: 112, indeed: 61, linkedin: 150, stepstone: 150, arbeitsagentur: 78 },
  errors: null,
};

describe("summarizeScrape", () => {
  it("shows time and board counts for a clean run", () => {
    const { tone, lines } = summarizeScrape(base);
    expect(tone).toBe("ok");
    expect(lines[0]).toBe("Last scraped: 8 h ago");
    expect(lines[1]).toBe("Linkedin 150, Stepstone 150, Xing 112, Arbeitsagentur 78, Indeed 61");
  });

  it("turns red with the reason when the run failed", () => {
    const { tone, lines } = summarizeScrape({
      ...base,
      status: "failed",
      errors: { message: "Run stalled — no progress heartbeat" },
    });
    expect(tone).toBe("error");
    expect(lines[0]).toMatch(/^Last scrape aborted/);
    expect(lines[1]).toMatch(/stopped responding/);
  });

  it("warns when some searches failed and errors when all did", () => {
    const errors = { "indeed:ki entwickler": "Error: Apify trigger failed: 402 Payment Required" };
    expect(summarizeScrape({ ...base, errors }).tone).toBe("warn");
    const all = summarizeScrape({ ...base, found: 0, errors });
    expect(all.tone).toBe("error");
    expect(all.lines).toContain('Indeed "ki entwickler": Apify credit used up (402).');
  });

  it("prefers a start error from this session", () => {
    const { tone, lines } = summarizeScrape(base, "Apify API key missing");
    expect(tone).toBe("error");
    expect(lines).toEqual(["Scrape could not start", "Apify API key missing"]);
  });
});

describe("explainScrapeError", () => {
  it("maps Apify status codes", () => {
    expect(explainScrapeError("Apify trigger failed: 401 Unauthorized")).toMatch(/API key/);
    expect(explainScrapeError("Error: Apify run aborted")).toBe("The Apify run aborted.");
  });
});
