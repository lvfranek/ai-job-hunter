import { describe, expect, it } from "vitest";
import {
  activeProfiles,
  automationMessage,
  DEFAULT_AUTOMATION,
  packQueue,
  planSteps,
  runSlot,
  sanitizeAutomation,
  searchesPerDay,
} from "./automation";

const pack = (name: string, n = 5) => ({
  name,
  keywords: Array.from({ length: n }, (_, i) => `${name} ${i}`),
});
const names = (packs: { name: string }[]) => packs.map((p) => p.name);

describe("sanitizeAutomation", () => {
  it("falls back to the defaults, switched off", () => {
    expect(sanitizeAutomation(null)).toEqual(DEFAULT_AUTOMATION);
    expect(sanitizeAutomation({ enabled: "yes", run_time: "25:00" })).toEqual(DEFAULT_AUTOMATION);
  });

  it("keeps valid values and clamps numbers", () => {
    const s = sanitizeAutomation({
      enabled: true,
      run_time: "18:30",
      profile_ids: ["a", "a", 1],
      packs_per_day: 99,
      max_age_days: 0,
      telegram_enabled: false,
    });
    expect(s).toEqual({
      enabled: true,
      run_time: "18:30",
      profile_ids: ["a"],
      packs_per_day: 4,
      max_age_days: 1,
      telegram_enabled: false,
    });
  });
});

describe("packQueue", () => {
  const packs = [pack("1"), pack("2"), pack("3")];

  it("rotates: never used first, then longest not used", () => {
    expect(names(packQueue("it", packs, [], []))).toEqual(["1", "2", "3"]);
    const day1 = { run_date: "2027-01-01", packs: { it: ["1", "2"] } };
    expect(names(packQueue("it", packs, [], [day1]))).toEqual(["3", "1", "2"]);
    const day2 = { run_date: "2027-01-02", packs: { it: ["3", "1"] } };
    expect(names(packQueue("it", packs, [], [day2, day1]))).toEqual(["2", "1", "3"]);
  });

  it("keeps the history of other profiles apart", () => {
    const run = { run_date: "2027-01-01", packs: { marketing: ["1"] } };
    expect(names(packQueue("it", packs, [], [run]))).toEqual(["1", "2", "3"]);
  });

  it("uses the search fields when there are no packs", () => {
    expect(packQueue("it", [], ["a", " a", "b"], [])).toEqual([
      { name: "Current keywords", keywords: ["a", "b"] },
    ]);
    expect(packQueue("it", [], [], [])).toEqual([]);
  });
});

describe("activeProfiles and searchesPerDay", () => {
  const profiles = [
    { id: "it", name: "IT", boards: 5, packs: [pack("1"), pack("2"), pack("3")] },
    { id: "pm", name: "Marketing", boards: 4, packs: [pack("a"), pack("b", 2)] },
  ];

  it("means every profile when none (or only deleted ones) are chosen", () => {
    expect(activeProfiles(profiles, { profile_ids: [] })).toHaveLength(2);
    expect(activeProfiles(profiles, { profile_ids: ["gone"] })).toHaveLength(2);
    expect(activeProfiles(profiles, { profile_ids: ["pm"] })).toEqual([profiles[1]]);
  });

  it("counts keywords × boards", () => {
    expect(searchesPerDay(profiles, { profile_ids: [], packs_per_day: 2 })).toBe(50 + 28);
    expect(searchesPerDay(profiles, { profile_ids: ["it"], packs_per_day: 1 })).toBe(25);
  });
});

describe("runSlot", () => {
  it("opens at the start time for three hours, in German time", () => {
    expect(runSlot(new Date("2027-01-02T01:59:00Z"), "03:00")).toBeNull();
    expect(runSlot(new Date("2027-01-02T02:00:00Z"), "03:00")).toBe("2027-01-02");
    expect(runSlot(new Date("2027-01-02T04:59:00Z"), "03:00")).toBe("2027-01-02");
    expect(runSlot(new Date("2027-01-02T05:00:00Z"), "03:00")).toBeNull();
    expect(runSlot(new Date("2027-07-02T01:00:00Z"), "03:00")).toBe("2027-07-02"); // summer
  });

  it("keeps the day when a late run crosses midnight", () => {
    expect(runSlot(new Date("2027-01-01T22:30:00Z"), "23:30")).toBe("2027-01-01");
    expect(runSlot(new Date("2027-01-02T00:10:00Z"), "23:30")).toBe("2027-01-01");
  });
});

describe("planSteps", () => {
  it("scrapes every pack, then scores each profile once", () => {
    const profiles = [
      { id: "it", name: "IT", boards: 5, packs: [pack("1"), pack("2"), pack("3")] },
      { id: "pm", name: "Marketing", boards: 5, packs: [pack("a")] },
      { id: "x", name: "Empty", boards: 5, packs: [] },
    ];
    const steps = planSteps(profiles, { profile_ids: [], packs_per_day: 2 });
    expect(steps.map((s) => `${s.type} ${s.profileId}`)).toEqual([
      "scrape it",
      "scrape it",
      "scrape pm",
      "score it",
      "score pm",
    ]);
  });
});

describe("automationMessage", () => {
  it("lists title and work arrangement per profile", () => {
    expect(
      automationMessage(
        [
          { profile: "IT", title: "AI Engineer", work: "hybrid" },
          { profile: "Marketing", title: "Campaign Manager", work: "remote" },
        ],
        0,
      ),
    ).toBe(
      "2 neue gute Jobs\n\nIT (1)\n• AI Engineer – Hybrid\n\nMarketing (1)\n• Campaign Manager – Remote",
    );
    expect(automationMessage([], 1)).toBe(
      "Heute keine neuen guten Jobs\n\n1 Schritt(e) fehlgeschlagen, siehe Settings",
    );
  });
});
