import { describe, expect, it } from "vitest";
import { toCandidate, type CandidatePreferences } from "@/lib/scoring-rules";
import {
  chunk,
  judgePosting,
  matchedResult,
  prepareDescription,
  toPostingFacts,
  type PostingMatch,
  type PostingRead,
} from "./job-scorer";

describe("prepareDescription", () => {
  it("returns a placeholder for no text", () => {
    expect(prepareDescription(null)).toBe("(no description available)");
    expect(prepareDescription("  ")).toBe("(no description available)");
  });

  it("keeps a long posting whole — requirements are often at the end", () => {
    const long = `${"x".repeat(5000)}\nDein Profil: 3 Tage im Büro`;
    expect(prepareDescription(long)).toBe(long);
  });

  it("cuts only a runaway posting, and says so", () => {
    const result = prepareDescription("x".repeat(20_000));
    expect(result.endsWith("…[cut]")).toBe(true);
    expect(result.length).toBeLessThan(13_000);
  });
});

describe("chunk", () => {
  it("splits items into groups of the given size", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("returns an empty array for empty input", () => {
    expect(chunk([], 3)).toEqual([]);
  });
});

const prefs: CandidatePreferences = {
  remote_ok: true,
  hybrid_ok: false,
  onsite_ok: false,
  excluded_employment_types: [],
  work_time_models: [],
  relevant_experience_years: 1,
  level: "junior",
  dealbreakers: "",
  own_skills: "React, TypeScript, CSS",
  basic_skills: "",
  spoken_languages: "Deutsch Muttersprache",
};

const job = {
  id: "1",
  title: "Frontend Developer",
  description: `Wir arbeiten 100% remote. ${"x".repeat(1000)}`,
  location: null,
  postal_code: null,
  country_code: null,
  latitude: null,
  longitude: null,
};

const read: PostingRead = {
  job_id: "1",
  role_summary: "Builds web frontends with React",
  tasks: ["Build UI components"],
  must_have: [
    { any_of: ["React"], kind: "skill" },
    { any_of: ["TypeScript"], kind: "skill" },
    { any_of: ["CSS"], kind: "skill" },
  ],
  nice_to_have: ["Kubernetes"],
  min_years: null,
  seniority: "junior",
  degree_required: "none",
  degree_alternative: false,
  work_model: "remote",
  remote_certain: true,
  office_days_per_week: null,
  work_model_quote: "100% remote",
  remote_countries: [],
  residence_required_in: [],
  work_locations: [],
  contract_form: "regular",
  work_time: "fulltime",
};

const match: PostingMatch = {
  job_id: "1",
  requirements: [
    { index: 1, status: "met", evidence: "React", specific: true, core: true, everyday: false },
    {
      index: 2,
      status: "met",
      evidence: "TypeScript",
      specific: true,
      core: true,
      everyday: false,
    },
    { index: 3, status: "met", evidence: "CSS", specific: true, core: false, everyday: false },
  ],
  task_fit: "same",
  main_activity: "building web frontends",
  dealbreakers: [],
  biggest_gap: "Only three years of CSS",
  chance: "very_good",
  reasoning: "  React and TypeScript fit.  ",
};

const judge = (
  r: Partial<PostingRead> = {},
  m: Partial<PostingMatch> = {},
  p: Partial<CandidatePreferences> = {},
) => judgePosting(job, { ...read, ...r }, { ...match, ...m }, toCandidate({ ...prefs, ...p }))!;

describe("judgePosting", () => {
  it("rates a fully met posting Very good and names the biggest gap", () => {
    const out = judge();
    expect(out.chance).toBe("very_good");
    expect(out.requirements.map((r) => r.status)).toEqual(["met", "met", "met"]);
    expect(out.reasoning).toBe("React and TypeScript fit. Biggest gap: Only three years of CSS.");
    expect(out.work_location).toBe("Remote");
    expect(out.blocker).toBeNull();
  });

  it("never lets the model raise the tier, only lower it", () => {
    expect(judge({}, { chance: "fair" }).chance).toBe("fair");
    const missing = judge(
      {},
      {
        requirements: [
          ...match.requirements.slice(0, 2),
          {
            index: 3,
            status: "missing",
            evidence: null,
            specific: true,
            core: false,
            everyday: false,
          },
        ],
      },
    );
    // A must-have the profile doesn't cover rules the job out.
    expect(missing.chance).toBe("low");
    expect(missing.blocker).toBe("Missing must-have: CSS");
  });

  it("doesn't believe a skill the profile doesn't show", () => {
    const out = judge(
      { must_have: [...read.must_have, { any_of: ["Kubernetes"], kind: "skill" }] },
      {
        requirements: [
          ...match.requirements,
          {
            index: 4,
            status: "met",
            evidence: "Kubernetes",
            specific: true,
            core: false,
            everyday: false,
          },
        ],
      },
    );
    expect(out.requirements[3].status).toBe("missing");
    expect(out.chance).toBe("low");
  });

  it("counts a must-have the model skipped as missing", () => {
    const out = judge({}, { requirements: match.requirements.slice(0, 2) });
    expect(out.requirements[2].status).toBe("missing");
  });

  it("rules a job out without step 3 and shows what the code checked", () => {
    const out = judgePosting(
      job,
      { ...read, must_have: [...read.must_have, { any_of: ["French C1"], kind: "language" }] },
      null,
      toCandidate(prefs),
    )!;
    expect(out.chance).toBe("low");
    expect(out.blocker).toBe("Missing language: French C1");
    expect(out.requirements).toEqual([
      { text: "French C1", kind: "language", status: "missing", specific: false },
    ]);
    expect(out.reasoning).toBe(
      "Builds web frontends with React. Biggest gap: Missing language: French C1.",
    );
  });

  it("needs step 3 when nothing rules the job out", () => {
    expect(judgePosting(job, read, null, toCandidate(prefs))).toBeNull();
  });

  it("rules a job out when a must-have is in neither list, and names it", () => {
    const out = judge(
      { must_have: [...read.must_have, { any_of: ["Kubernetes"], kind: "skill" }] },
      {
        requirements: [
          ...match.requirements,
          {
            index: 4,
            status: "missing",
            evidence: null,
            specific: true,
            core: false,
            everyday: false,
          },
        ],
      },
    );
    expect(out.chance).toBe("low");
    expect(out.blocker).toBe("Missing must-have: Kubernetes");
    expect(out.reasoning).toBe(
      "React and TypeScript fit. Biggest gap: Missing must-have: Kubernetes.",
    );
  });

  it("never counts an everyday skill as a gap", () => {
    const out = judge(
      { must_have: [...read.must_have, { any_of: ["MS Office"], kind: "skill" }] },
      {
        requirements: [
          ...match.requirements,
          { index: 4, status: "met", evidence: null, specific: true, core: false, everyday: true },
        ],
      },
    );
    expect(out.requirements[3].status).toBe("met");
    expect(out.chance).toBe("very_good");
  });

  it("ignores nice-to-haves, wherever the profile stands on them", () => {
    // Kubernetes is only a nice-to-have in the default read.
    expect(judge().chance).toBe("very_good");
  });

  it("names the candidate's own dealbreaker item the model says applies", () => {
    const own = { dealbreakers: "Kaltakquise, Schichtarbeit" };
    const yes = [
      { index: 1, applies: false },
      { index: 2, applies: true },
    ];
    expect(judge({}, { dealbreakers: yes }, own).blocker).toBe("Dealbreaker: Schichtarbeit");
    expect(judge({}, { dealbreakers: [{ index: 1, applies: false }] }, own).blocker).toBeNull();
    // An item that doesn't exist is ignored.
    expect(judge({}, { dealbreakers: [{ index: 5, applies: true }] }, own).blocker).toBeNull();
  });
});

describe("toPostingFacts — the work model", () => {
  it("makes remote with office days hybrid", () => {
    expect(
      toPostingFacts({ ...read, work_model: "remote", office_days_per_week: 2 }, job).arrangement,
    ).toBe("hybrid");
  });

  it("reads a board location of Home Office as remote, not certain, when the text says nothing", () => {
    const facts = toPostingFacts(
      { ...read, work_model: "unknown" },
      { ...job, location: "Home Office" },
    );
    expect(facts.arrangement).toBe("remote");
    expect(facts.remoteCertain).toBe(false);
  });

  it("lets the text overrule a Home Office location", () => {
    expect(
      toPostingFacts(
        { ...read, work_model: "hybrid", work_model_quote: "2 Tage im Büro" },
        { ...job, location: "Home Office" },
      ).arrangement,
    ).toBe("hybrid");
  });

  it("hands the model's cities to locate", () => {
    const seen: string[][] = [];
    const facts = toPostingFacts(
      { ...read, work_model: "hybrid", work_locations: ["München"] },
      job,
      (cities) => {
        seen.push(cities);
        return [{ label: "München", points: [[48.14, 11.58]] }];
      },
    );
    expect(seen).toEqual([["München"]]);
    expect(facts.places[0].label).toBe("München");
  });
});

describe("matchedResult — where the job is", () => {
  const candidate = toCandidate({ ...prefs, hybrid_ok: true, onsite_ok: true }, [
    { label: "Hamburg", points: [[53.55, 9.99]], radiusKm: 10 },
  ]);

  it("measures a hybrid job and rules it out when too far", () => {
    const out = judgePosting(
      job,
      { ...read, work_model: "hybrid", office_days_per_week: 2 },
      match,
      candidate,
    );
    // No place data given: nothing to measure, so not ruled out.
    expect(out?.chance).toBe("very_good");
    const facts = {
      ...toPostingFacts({ ...read, work_model: "hybrid", work_model_quote: "2 Tage im Büro" }, job),
      places: [{ label: "München", points: [[48.14, 11.58]] as [number, number][] }],
    };
    const far = matchedResult(job, facts, match, candidate);
    expect(far.chance).toBe("low");
    expect(far.distance_km).toBe(612);
    expect(far.work_location).toBe("München");
  });

  it("never measures a remote job, wherever the company is", () => {
    const facts = {
      ...toPostingFacts(read, job),
      places: [{ label: "München", points: [[48.14, 11.58]] as [number, number][] }],
    };
    const out = matchedResult(job, facts, match, candidate);
    expect(out.chance).toBe("very_good");
    expect(out.distance_km).toBeNull();
  });
});
