import { describe, expect, it } from "vitest";
import type { Requirement } from "./chance";
import type { Home, PlacePoints } from "./geo/distance";
import {
  evidenceIn,
  normalizeEvidence,
  verifyRequirements,
  checklistChance,
  computeChance,
  normalizeRequirements,
  toCandidate,
  isOfficeOk,
  languageStatus,
  spokenLanguages,
  type CandidatePreferences,
  type PostingFacts,
} from "./scoring-rules";

// A remote-only, mid-level candidate unless a test says otherwise.
const prefs = (overrides: Partial<CandidatePreferences> = {}): CandidatePreferences => ({
  remote_ok: true,
  hybrid_ok: false,
  onsite_ok: false,
  excluded_employment_types: [],
  work_time_models: [],
  relevant_experience_years: null,
  level: "mid",
  dealbreakers: "",
  own_skills: "Git, React, Next.js, TypeScript, JavaScript, Python, Django, HTML, CSS",
  basic_skills: "",
  spoken_languages: "",
  ...overrides,
});

const met = (text: string): Requirement => ({ text, kind: "skill", status: "met" });
const partial = (text: string): Requirement => ({ text, kind: "skill", status: "partial" });
const missing = (text: string): Requirement => ({ text, kind: "skill", status: "missing" });

const ALL_MET = [met("React"), met("TypeScript"), met("Node.js"), met("REST APIs")];

const facts = (overrides: Partial<PostingFacts> = {}): PostingFacts => ({
  title: "Full Stack Developer (m/w/d)",
  level: "junior",
  requiredYears: null,
  arrangement: "remote",
  contractForm: "regular",
  workTime: "fulltime",
  taskFit: "same",
  requirements: ALL_MET,
  dealbreaker: null,
  descriptionChars: 2000,
  workLocations: [],
  places: [],
  ...overrides,
});

const judge = (
  f: Partial<PostingFacts> = {},
  p: Partial<CandidatePreferences> = {},
  homes: Home[] = [],
) => computeChance(facts(f), toCandidate(prefs(p), homes));

describe("normalizeRequirements", () => {
  it("drops soft skills but keeps language requirements", () => {
    expect(
      normalizeRequirements([
        { text: "Teamfähigkeit", kind: "skill", status: "missing" },
        { text: "sicheres Auftreten", kind: "skill", status: "missing" },
        { text: "Hohes Maß an Eigeninitiative", kind: "skill", status: "met" },
        {
          text: "Kommunikationsfähigkeit auf Deutsch und Englisch",
          kind: "language",
          status: "met",
        },
        { text: "React", kind: "skill", status: "met" },
      ]).map((r) => r.text),
    ).toEqual(["Kommunikationsfähigkeit auf Deutsch und Englisch", "React"]);
  });

  it("keeps at most four requirements as core", () => {
    const raw = Array.from({ length: 7 }, (_, i) => ({
      text: `Skill ${i}`,
      kind: "skill",
      status: "met",
      core: true,
    }));
    expect(normalizeRequirements(raw).filter((r) => r.core)).toHaveLength(4);
  });

  it("drops years-of-experience entries, invalid statuses and duplicates", () => {
    expect(
      normalizeRequirements([
        { text: "3+ Jahre Berufserfahrung", kind: "skill", status: "missing" },
        { text: "Mehrjährige Erfahrung im Vertrieb", kind: "skill", status: "partial" },
        { text: "Erste Berufserfahrung in der Softwareentwicklung", kind: "skill", status: "met" },
        { text: "First professional experience", kind: "skill", status: "met" },
        { text: "React", kind: "skill", status: "maybe" },
        { text: "SAP", kind: "tool", status: "met" },
        { text: "sap", kind: "skill", status: "missing" },
        { text: "  ", kind: "skill", status: "met" },
        "React",
      ]),
    ).toEqual([
      { text: "SAP", kind: "skill", status: "met", evidence: null, core: false, specific: true },
    ]);
  });

  it("keeps first experience WITH a tool, which is a skill", () => {
    expect(
      normalizeRequirements([
        { text: "Erste Erfahrung mit React", kind: "skill", status: "met" },
      ]).map((r) => r.text),
    ).toEqual(["Erste Erfahrung mit React"]);
  });

  it("reads specific, treating a missing flag as specific", () => {
    expect(
      normalizeRequirements([
        { text: "React", kind: "skill", status: "met", specific: true },
        { text: "Software engineering", kind: "skill", status: "met", specific: false },
        { text: "SAP", kind: "skill", status: "met" },
      ]).map((r) => r.specific),
    ).toEqual([true, false, true]);
  });

  it("keeps the first eight in posting order and shortens long text", () => {
    const raw = Array.from({ length: 10 }, (_, i) => ({
      text: i === 0 ? "x".repeat(80) : `Skill ${i}`,
      kind: "skill",
      status: "met",
    }));
    const out = normalizeRequirements(raw);
    expect(out).toHaveLength(8);
    expect(out[0].text).toHaveLength(60);
    expect(out[7].text).toBe("Skill 7");
  });

  it("returns an empty list for anything that isn't an array", () => {
    expect(normalizeRequirements(null)).toEqual([]);
    expect(normalizeRequirements({ text: "React" })).toEqual([]);
  });
});

describe("toCandidate", () => {
  it('reads "" as not given but keeps 0 years', () => {
    expect(toCandidate(prefs({ relevant_experience_years: 0 })).experienceYears).toBe(0);
    expect(
      toCandidate(prefs({ relevant_experience_years: "" as unknown as null })).experienceYears,
    ).toBeNull();
  });

  it("falls back to mid-level for an unknown level", () => {
    expect(toCandidate(prefs({ level: "senior" })).level).toBe("senior");
    expect(toCandidate(prefs({ level: "boss" })).level).toBe("mid");
  });

  it("uses only the skill chips and languages as evidence", () => {
    const c = toCandidate(
      prefs({ own_skills: "Excel", basic_skills: "SAP", spoken_languages: "German native" }),
    );
    expect(c.profile).toEqual({ strong: "excel german native", basic: "sap" });
  });
});

describe("checklistChance", () => {
  it("rates a fully covered checklist Very good", () => {
    expect(checklistChance(ALL_MET)).toBe("very_good");
  });

  it("needs every must-have fully met for Very good", () => {
    expect(checklistChance([met("A"), met("B"), met("C"), partial("D")])).toBe("good");
    expect(checklistChance([met("A"), met("B"), partial("C"), partial("D")])).toBe("good");
  });

  it("never rates a checklist with a missing must-have Very good", () => {
    expect(checklistChance([met("A"), met("B"), met("C"), missing("D")])).toBe("good");
  });

  const core = (r: Requirement): Requirement => ({ ...r, core: true });

  it("weighs the core requirements most", () => {
    // Every core requirement met, one side requirement missing: Good, never Very good.
    expect(
      checklistChance([
        core(met("TypeScript")),
        core(met("React or OpenUI5")),
        core(met("JavaScript")),
        met("PostgreSQL"),
        met("Code review"),
        met("Documentation"),
        partial("Prompting"),
        missing("Automated tests"),
      ]),
    ).toBe("good");
    // One key requirement missing: never Very good, Good only when nearly all else fits.
    const oneKeyGap = [
      core(missing("Accessibility")),
      core(met("HTML")),
      core(met("JavaScript")),
      met("SCSS"),
      met("Tailwind"),
      met("Vue.js"),
      met("Git"),
      met("Figma"),
    ];
    expect(checklistChance(oneKeyGap)).toBe("good");
    expect(
      checklistChance([
        core(missing("TypeScript")),
        core(met("React")),
        met("Git"),
        missing("SQL"),
      ]),
    ).toBe("fair");
    // Two key requirements missing: Fair at best.
    expect(
      checklistChance([
        core(missing("Java")),
        core(missing("Spring")),
        met("Git"),
        met("SQL"),
        met("Docker"),
      ]),
    ).toBe("fair");
    // A core requirement only partly met: Good at most.
    expect(
      checklistChance([core(partial("TypeScript")), core(met("React")), met("Git"), met("CSS")]),
    ).toBe("good");
  });

  it("takes the first requirements as core when the model marks none", () => {
    // A gap in the first (core) requirement keeps it from Very good…
    expect(checklistChance([missing("A"), met("B"), met("C"), met("D"), met("E")])).toBe("good");
    // …and with a second gap elsewhere it's Fair.
    expect(checklistChance([missing("A"), met("B"), met("C"), missing("D"), met("E")])).toBe(
      "fair",
    );
    expect(checklistChance([met("A"), met("B"), met("C"), met("D"), missing("E")])).toBe("good");
  });

  it("drops to Fair and Low as coverage falls", () => {
    expect(checklistChance([met("A"), met("B"), met("C"), missing("D"), missing("E")])).toBe(
      "good",
    );
    expect(checklistChance([met("A"), missing("B"), met("C"), met("D"), missing("E")])).toBe(
      "fair",
    );
    expect(
      checklistChance([
        met("A"),
        met("B"),
        met("C"),
        missing("D"),
        missing("E"),
        missing("F"),
        missing("G"),
        missing("H"),
      ]),
    ).toBe("low");
  });

  it("needs at least three must-haves for Very good", () => {
    expect(checklistChance([met("A"), met("B")])).toBe("good");
    expect(checklistChance([])).toBe("good");
  });
});

describe("computeChance — the complaint that started this", () => {
  // Posting asks for 3-4 years, every skill matches. Candidate has 1 year and
  // wants junior roles. This used to score 95.
  const posting = { requiredYears: 3, level: "mid" as const };

  it("is Fair with 1 year of experience", () => {
    const out = judge(posting, { relevant_experience_years: 1, level: "junior" });
    expect(out.chance).toBe("fair");
    expect(out.downgrades).toEqual(["Asks 3 years, you have 1 year in this field – at most Fair"]);
  });

  it("is Good with 2 years of experience", () => {
    expect(judge(posting, { relevant_experience_years: 2, level: "junior" }).chance).toBe("good");
  });

  it("is Low when the posting asks for 4 years", () => {
    const out = judge({ requiredYears: 4 }, { relevant_experience_years: 1 });
    expect(out.chance).toBe("low");
    expect(out.blockers).toEqual([
      "4 years of experience required – you have 1 year in this field",
    ]);
  });

  it("is Low for a senior role below the senior level", () => {
    const out = judge({ level: "senior" }, { relevant_experience_years: 1, level: "junior" });
    expect(out.chance).toBe("low");
    expect(out.blockers).toEqual(["Senior role – your level is Junior"]);
  });
});

describe("computeChance — blockers", () => {
  it("rates a fitting job Very good", () => {
    expect(judge()).toEqual({
      chance: "very_good",
      blockers: [],
      downgrades: [],
      distanceKm: null,
      workLocation: null,
    });
  });

  it("blocks a hybrid job for a remote-only candidate", () => {
    const out = judge({ arrangement: "hybrid" });
    expect(out.chance).toBe("low");
    expect(out.blockers).toEqual(["Hybrid with office days – you don't want hybrid jobs"]);
  });

  it("blocks a posting that never says it's remote for a remote-only candidate", () => {
    const out = judge({ arrangement: null });
    expect(out.chance).toBe("low");
    expect(out.blockers).toEqual(["Not clearly remote – the posting never says it's remote"]);
  });

  it("doesn't hold back a posting that doesn't say how it's worked when office work is fine", () => {
    expect(judge({ arrangement: null }, { hybrid_ok: true, onsite_ok: true }).chance).toBe(
      "very_good",
    );
    expect(judge({ arrangement: "onsite" }, { hybrid_ok: true, onsite_ok: true }).chance).toBe(
      "very_good",
    );
  });

  it("blocks a remote job when remote isn't wanted", () => {
    const out = judge(
      { arrangement: "remote" },
      { remote_ok: false, hybrid_ok: true, onsite_ok: true },
    );
    expect(out.chance).toBe("low");
    expect(out.blockers).toEqual(["Remote – you don't want fully remote jobs"]);
    expect(
      judge({ arrangement: "hybrid" }, { remote_ok: false, hybrid_ok: true, onsite_ok: true })
        .chance,
    ).toBe("very_good");
  });

  it("blocks an excluded contract form the title names", () => {
    const out = judge(
      { title: "Werkstudent Frontend (m/w/d)", contractForm: "werkstudent" },
      { excluded_employment_types: ["werkstudent"] },
    );
    expect(out.chance).toBe("low");
    expect(out.blockers).toEqual(["Working student position – not a contract form you accept"]);
  });

  it("blocks on the title even when the model read it as regular", () => {
    const out = judge(
      { title: "Praktikum Marketing", contractForm: "regular" },
      { excluded_employment_types: ["praktikum"] },
    );
    expect(out.blockers).toEqual(["Internship – not a contract form you accept"]);
  });

  it("blocks an excluded contract form the model alone reports, too", () => {
    const out = judge(
      { contractForm: "werkstudent" },
      { excluded_employment_types: ["werkstudent"] },
    );
    expect(out.chance).toBe("low");
    expect(out.blockers).toEqual(["Working student position – not a contract form you accept"]);
  });

  it("blocks a senior title below the senior level", () => {
    const out = judge({ title: "Senior Fullstack-Entwickler (m/w/d)", level: "mid" });
    expect(out.blockers).toEqual(["Senior role – your level is Mid-level"]);
  });

  it('leaves "(Senior)" titles to the model\'s level', () => {
    const out = judge({ title: "(Senior) Python Developer", level: "mid" }, { level: "mid" });
    expect(out.chance).toBe("very_good");
  });

  it("allows senior roles at the senior level", () => {
    expect(judge({ level: "senior" }, { level: "senior" }).chance).toBe("very_good");
  });

  it("judges the work, not the title or its programming language", () => {
    // "Solution Architect" can be anything: matching requirements keep it on top.
    expect(judge({ title: "Solution Architect (m/w/d)" }).chance).toBe("very_good");
    // A programming language you don't have is a missing must-have like any other.
    const java = judge({
      title: "Java Fullstack Developer (all genders)",
      requirements: [
        { ...missing("Java"), core: true },
        { ...met("React"), core: true },
        met("SQL"),
        met("Git"),
        met("REST APIs"),
      ],
    });
    expect(java.blockers).toEqual(["Missing must-have: Java"]);
    expect(java.chance).toBe("low");
  });

  it("blocks a missing language and a missing qualification alike", () => {
    const out = judge({
      requirements: [
        ...ALL_MET,
        { text: "Pflegeexamen", kind: "qualification", status: "missing" },
        { text: "German C1", kind: "language", status: "missing" },
      ],
    });
    expect(out.blockers).toEqual([
      "Missing must-have: Pflegeexamen",
      "Missing language: German C1",
    ]);
    const degree = judge({
      requirements: [
        ...ALL_MET,
        met("Git"),
        met("SQL"),
        { text: "B.Sc. Informatik", kind: "qualification", status: "missing", core: true },
      ],
    });
    expect(degree.blockers).toEqual(["Missing must-have: B.Sc. Informatik"]);
    expect(degree.chance).toBe("low");
  });

  it("does not block a partly met language, but it isn't Very good", () => {
    const out = judge({
      requirements: [...ALL_MET, { text: "German C1", kind: "language", status: "partial" }],
    });
    expect(out.blockers).toEqual([]);
    expect(out.chance).toBe("good");
  });

  it("blocks a dealbreaker only when the candidate wrote some", () => {
    expect(judge({ dealbreaker: "Shift work" }).chance).toBe("very_good");
    const out = judge({ dealbreaker: "Shift work" }, { dealbreakers: "No shift work" });
    expect(out.blockers).toEqual(["Dealbreaker: Shift work"]);
  });

  it("lists every broken rule", () => {
    const out = judge(
      { arrangement: "onsite", workTime: "minijob" },
      { work_time_models: ["vollzeit"] },
    );
    expect(out.blockers).toEqual([
      "On-site, no home office – you don't want on-site jobs",
      "Minijob – not a working time you accept",
    ]);
  });
});

describe("computeChance — distance", () => {
  // Tiny stand-ins for the place data: a city is a few points, one per postcode.
  const hamburg: Home = {
    label: "Hamburg",
    points: [
      [53.55, 9.99],
      [53.65, 10.02],
    ],
    radiusKm: 10,
  };
  const berlin: Home = { label: "Berlin", points: [[52.52, 13.4]], radiusKm: 30 };
  const norderstedt: PlacePoints = { label: "Norderstedt", points: [[53.7, 10.0]] };
  const munich: PlacePoints = { label: "München", points: [[48.14, 11.58]] };
  const potsdam: PlacePoints = { label: "Potsdam", points: [[52.4, 13.06]] };
  const hybrid = { remote_ok: true, hybrid_ok: true, onsite_ok: true };
  const office = { remote_ok: false, hybrid_ok: true, onsite_ok: true };

  it("blocks an office job outside every radius and says how far", () => {
    const out = judge({ arrangement: "hybrid", places: [munich] }, hybrid, [hamburg, berlin]);
    expect(out.chance).toBe("low");
    expect(out.blockers).toEqual([
      "Office in München, 504 km away – you want within 10 km of Hamburg or 30 km of Berlin",
    ]);
    expect(out.distanceKm).toBe(504);
    expect(out.workLocation).toBe("München");
  });

  it("measures from the edge of the city's area", () => {
    const out = judge({ arrangement: "onsite", places: [norderstedt] }, office, [hamburg]);
    expect(out.chance).toBe("very_good");
    expect(out.distanceKm).toBe(6);
  });

  it("passes when any of several places is within any radius", () => {
    const out = judge({ arrangement: "hybrid", places: [munich, potsdam] }, hybrid, [
      hamburg,
      berlin,
    ]);
    expect(out.blockers).toEqual([]);
    expect(out.workLocation).toBe("Potsdam");
  });

  it("counts a job right on the radius as inside it", () => {
    const edge: PlacePoints = { label: "Edge", points: [[53.65 + 10 / 111.2, 10.02]] };
    const km = judge({ arrangement: "onsite", places: [edge] }, office, [hamburg]).distanceKm;
    expect(km).toBe(10);
    const tight = { ...hamburg, radiusKm: Math.ceil(10.01) };
    expect(judge({ arrangement: "onsite", places: [edge] }, office, [tight]).chance).toBe(
      "very_good",
    );
  });

  it("holds back a far job that doesn't say how it's worked, without ruling it out", () => {
    const out = judge({ arrangement: null, places: [munich] }, hybrid, [hamburg]);
    expect(out.chance).toBe("fair");
    expect(out.blockers).toEqual([]);
    expect(out.downgrades).toEqual([
      "Work model not stated, office in München is 612 km away – at most Fair",
    ]);
  });

  it("leaves remote jobs alone and doesn't show a distance for them", () => {
    const out = judge({ arrangement: "remote", places: [munich] }, hybrid, [hamburg]);
    expect(out.chance).toBe("very_good");
    expect(out.distanceKm).toBeNull();
  });

  it("ignores the cities when office jobs aren't wanted", () => {
    const out = judge({ arrangement: "remote", places: [munich] }, {}, [hamburg]);
    expect(toCandidate(prefs(), [hamburg]).homes).toEqual([]);
    expect(out.distanceKm).toBeNull();
  });

  it("only notes an unknown location — just a job that's provably too far is held back", () => {
    const out = judge({ arrangement: "hybrid", places: [] }, hybrid, [hamburg, berlin]);
    expect(out.chance).toBe("very_good");
    expect(out.downgrades).toEqual(["Location unknown – check the distance yourself"]);
  });

  it("has nothing to measure without places or cities", () => {
    expect(judge({ arrangement: "remote", places: [] }, hybrid, [hamburg]).distanceKm).toBeNull();
    expect(judge({ arrangement: "onsite", places: [munich] }, office, []).chance).toBe("very_good");
  });

  it("decides by place, not hybrid or on-site, once cities are set", () => {
    const near = judge({ arrangement: "onsite", places: [norderstedt] }, hybrid, [hamburg]);
    expect(near.chance).toBe("very_good");
    const far = judge({ arrangement: "onsite", places: [munich] }, hybrid, [hamburg]);
    expect(far.blockers).toEqual([
      "Office in München, 612 km away – you want within 10 km of Hamburg",
    ]);
  });

  it("still blocks office jobs when office jobs aren't wanted", () => {
    const out = judge({ arrangement: "hybrid", places: [norderstedt] }, {}, [hamburg]);
    expect(out.blockers).toEqual(["Hybrid with office days – you don't want hybrid jobs"]);
    expect(out.distanceKm).toBeNull();
  });
});

describe("verifyRequirements — the model's claims need proof", () => {
  const candidate = toCandidate(
    prefs({
      own_skills: "React, Next.js, TypeScript, KI-Tools (Claude Code, etc.), Shopify-Agentur",
      basic_skills: "Docker, n8n",
      spoken_languages: "Deutsch: Muttersprache C2, Englisch C1",
    }),
  );
  const claim = (text: string, evidence: string | null, kind: Requirement["kind"] = "skill") =>
    ({ text, kind, status: "met", evidence }) as Requirement;
  const statuses = (reqs: Requirement[]) =>
    verifyRequirements(reqs, candidate).map((r) => r.status);

  it("keeps a claim whose quote is in the profile", () => {
    expect(
      statuses([
        claim("React", "React"),
        claim("Next.js", "next js"),
        claim("Claude Code", "Claude Code"),
        claim("E-Commerce", "Shopify-Agentur"),
        claim("German C1", "Deutsch Muttersprache", "language"),
      ]),
    ).toEqual(["met", "met", "met", "partial", "met"]);
  });

  it("turns an invented or missing quote into missing", () => {
    expect(
      statuses([claim("Kubernetes", "Kubernetes"), claim("Power BI", null), claim("SQL", "")]),
    ).toEqual(["missing", "missing", "missing"]);
  });

  describe("general requirements (specific: false)", () => {
    const general = (text: string, evidence: string | null) =>
      ({ ...claim(text, evidence), specific: false }) as Requirement;
    const withSuccess = toCandidate(
      prefs({
        own_skills: "TypeScript, React, Next.js, Python, Django, Customer Success",
        basic_skills: "Docker",
      }),
    );
    const check = (reqs: Requirement[], c = withSuccess) =>
      verifyRequirements(reqs, c).map((r) => r.status);

    it("needs no shared word when the quote is in the strong list", () => {
      expect(
        check([
          general("Software engineering", "TypeScript"),
          general("Kundenberatung", "Customer Success"),
        ]),
      ).toEqual(["met", "met"]);
    });

    it("counts a quote from the basics as partly met", () => {
      expect(check([general("DevOps experience", "Docker")])).toEqual(["partial"]);
    });

    it("counts a quote that isn't in the profile as partly met, not missing", () => {
      expect(check([general("Automation", "Zapier"), general("API integration", null)])).toEqual([
        "partial",
        "partial",
      ]);
    });

    it("keeps the strict check for named tools", () => {
      const tool = (text: string, evidence: string | null) =>
        ({ ...claim(text, evidence), specific: true }) as Requirement;
      expect(check([tool("Kubernetes", "TypeScript"), tool("Power BI", "Power BI")])).toEqual([
        "partial",
        "missing",
      ]);
      expect(statuses([tool("Kubernetes", "Docker")])).toEqual(["partial"]);
    });
  });

  it("lets any degree meet a whole group of degrees", () => {
    const office = toCandidate(prefs({ own_skills: "Kauffrau für Büromanagement, DATEV" }));
    const degree = (text: string) =>
      ({ ...claim(text, "Kauffrau für Büromanagement"), specific: true }) as Requirement;
    expect(
      verifyRequirements(
        [degree("Abgeschlossene kaufmännische Ausbildung"), degree("Studium der Informatik")],
        office,
      ).map((r) => r.status),
    ).toEqual(["met", "partial"]);
  });

  it("counts a quote from the basics list as partly met", () => {
    expect(statuses([claim("Docker", "Docker")])).toEqual(["partial"]);
  });

  it("leaves missing claims and unstated languages alone", () => {
    const quiet = toCandidate(prefs({ spoken_languages: "" }));
    const reqs = [
      claim("German C1", null, "language"),
      { ...claim("Go", null), status: "missing" },
    ];
    expect(verifyRequirements(reqs as Requirement[], quiet).map((r) => r.status)).toEqual([
      "met",
      "missing",
    ]);
  });

  it("counts a neighbouring tool as partly met, not met", () => {
    expect(
      statuses([claim("Microsoft Azure", "React"), claim("Python-Kenntnisse", "React")]),
    ).toEqual(["partial", "partial"]);
    expect(statuses([claim("Sehr gute React-Kenntnisse", "React")])).toEqual(["met"]);
  });

  it("matches whole words, not fragments", () => {
    const profile = normalizeEvidence("Tailwind, Vue.js");
    expect(evidenceIn(profile, "AI")).toBe(false);
    expect(evidenceIn(profile, "Vue")).toBe(true);
  });
});

describe("computeChance — caps", () => {
  it("caps a one-year gap at Good and leaves no gap alone", () => {
    expect(judge({ requiredYears: 2 }, { relevant_experience_years: 1 }).chance).toBe("good");
    expect(judge({ requiredYears: 1 }, { relevant_experience_years: 0 }).chance).toBe("good");
    expect(judge({ requiredYears: 2 }, { relevant_experience_years: 2 }).chance).toBe("very_good");
  });

  it("rounds a partial year of gap up", () => {
    expect(judge({ requiredYears: 2 }, { relevant_experience_years: 0.5 }).chance).toBe("fair");
  });

  it("skips the gap rule without the candidate's experience", () => {
    expect(judge({ requiredYears: 5, level: "mid" }).chance).toBe("very_good");
  });

  it("caps by level only when the posting states no years", () => {
    const junior = { level: "junior" };
    const out = judge({ level: "mid" }, junior);
    expect(out.chance).toBe("fair");
    expect(out.downgrades).toEqual(["Mid-level role, above your level – at most Fair"]);
    expect(
      judge({ level: "mid", requiredYears: 2 }, { ...junior, relevant_experience_years: 1 }).chance,
    ).toBe("good");
  });

  it("never holds back a role below the candidate's level", () => {
    expect(judge({ level: "junior" }, { level: "senior" }).chance).toBe("very_good");
  });

  it("caps tasks that only partly match or differ, whatever the title", () => {
    const adjacent = judge({ taskFit: "adjacent" });
    expect(adjacent.chance).toBe("good");
    expect(adjacent.downgrades).toEqual(["Tasks only partly match your experience – at most Good"]);
    expect(judge({ taskFit: "different" }).chance).toBe("fair");
    expect(judge({ taskFit: null }).chance).toBe("very_good");
  });

  it("does not let a few met requirements carry a different line of work", () => {
    // "Lagerhelfer, Führerschein B" — the one requirement is met, the work isn't yours.
    const out = judge({ requirements: [met("Führerschein B")], taskFit: "different" });
    expect(out.chance).toBe("fair");
  });

  it("blocks a working time the candidate doesn't accept", () => {
    const fullTime = { work_time_models: ["vollzeit"] };
    expect(judge({ workTime: "parttime" }, fullTime).blockers).toEqual([
      "Part-time – not a working time you accept",
    ]);
    expect(judge({ workTime: "both" }, fullTime).chance).toBe("very_good");
    expect(judge({ workTime: null }, fullTime).chance).toBe("very_good");
  });

  it("caps vague postings", () => {
    const few = judge({ requirements: [met("React"), met("TypeScript")] });
    expect(few.chance).toBe("good");
    expect(few.downgrades).toEqual(["Posting names few concrete requirements – at most Good"]);
    expect(judge({ descriptionChars: 120 }).chance).toBe("fair");
  });

  it("never raises a tier and lists every cap that applies", () => {
    const out = judge(
      {
        requirements: [met("A"), partial("B"), met("C"), met("D"), partial("E")],
        taskFit: "adjacent",
        requiredYears: 2,
        proposedChance: "fair",
      },
      { relevant_experience_years: 1 },
    );
    expect(out.chance).toBe("fair");
    expect(out.downgrades).toEqual([
      "Asks 2 years, you have 1 year in this field – at most Good",
      "2 must-haves are only partly met – at most Good",
      "Tasks only partly match your experience – at most Good",
    ]);
  });

  it("lets the model's own tier lower the result, never raise it", () => {
    expect(judge({ proposedChance: "fair" }).chance).toBe("fair");
    expect(
      judge({ proposedChance: "very_good", requirements: [...ALL_MET, partial("X")] }).chance,
    ).toBe("good");
  });
});

describe("checkBlockers — the new preferences", () => {
  const hamburg: Home = { label: "Hamburg", points: [[53.55, 9.99]], radiusKm: 25 };
  const berlin: PlacePoints = { label: "Berlin", points: [[52.52, 13.4]] };
  const munich: PlacePoints = { label: "München", points: [[48.14, 11.58]] };
  const all = { remote_ok: true, hybrid_ok: true, onsite_ok: true };

  it("splits hybrid from on-site", () => {
    const hybridOnly = { ...all, onsite_ok: false };
    expect(judge({ arrangement: "hybrid" }, hybridOnly).chance).toBe("very_good");
    expect(judge({ arrangement: "onsite" }, hybridOnly).blockers).toEqual([
      "On-site, no home office – you don't want on-site jobs",
    ]);
    expect(isOfficeOk({ hybrid_ok: false, onsite_ok: true })).toBe(true);
    expect(isOfficeOk({ hybrid_ok: false, onsite_ok: false })).toBe(false);
  });

  it("blocks remote jobs limited to another country, only when the country is set", () => {
    expect(judge({ remoteCountries: ["AT"] }, { remote_country: "DE" }).blockers).toEqual([
      "Remote only from AT – you live in DE",
    ]);
    expect(judge({ remoteCountries: ["DE", "AT"] }, { remote_country: "DE" }).chance).toBe(
      "very_good",
    );
    expect(judge({ remoteCountries: ["AT"] }).chance).toBe("very_good");
  });

  it("checks where a remote worker must live against the cities", () => {
    const out = judge({ residencePlaces: [berlin] }, all, [hamburg]);
    expect(out.blockers).toEqual([
      "Must live in or near Berlin – you want within 25 km of Hamburg",
    ]);
  });

  it("never measures a remote job, but caps an uncertain one when office days there would fail", () => {
    const certain = judge({ places: [munich] }, all, [hamburg]);
    expect(certain.chance).toBe("very_good");
    expect(certain.distanceKm).toBeNull();
    const unsure = judge({ remoteCertain: false, places: [munich] }, all, [hamburg]);
    expect(unsure.chance).toBe("good");
    expect(unsure.blockers).toEqual([]);
    expect(unsure.downgrades[0]).toBe(
      "Remote not certain – the posting only says home office is possible – at most Good",
    );
    // Near enough for office days anyway: just a note.
    const near = judge(
      { remoteCertain: false, places: [{ label: "Hamburg", points: [[53.56, 10.0]] }] },
      all,
      [hamburg],
    );
    expect(near.chance).toBe("very_good");
    expect(near.downgrades).toEqual([
      "Remote not certain – the posting only says home office is possible",
    ]);
  });

  it("checks a mandatory degree against the candidate's, only when stated and without alternative", () => {
    expect(judge({ degreeRequired: "master" }, { highest_degree: "bachelor" }).blockers).toEqual([
      "Master's degree required, no alternative – you have bachelor's degree",
    ]);
    expect(
      judge({ degreeRequired: "master", degreeAlternative: true }, { highest_degree: "bachelor" })
        .chance,
    ).toBe("very_good");
    expect(judge({ degreeRequired: "bachelor" }, { highest_degree: "master" }).chance).toBe(
      "very_good",
    );
    expect(judge({ degreeRequired: "master" }).chance).toBe("very_good");
  });

  it("compares required years with the years in the field", () => {
    expect(judge({ requiredYears: 3 }, { relevant_experience_years: 1 }).downgrades).toEqual([
      "Asks 3 years, you have 1 year in this field – at most Fair",
    ]);
    expect(judge({ requiredYears: 3 }, { relevant_experience_years: 5 }).chance).toBe("very_good");
  });

  it("blocks a language the profile clearly lacks before the model is asked", () => {
    const p = { spoken_languages: "Deutsch Muttersprache, Englisch B1" };
    expect(judge({ mustHaves: [{ anyOf: ["French B2"], kind: "language" }] }, p).blockers).toEqual([
      "Missing language: French B2",
    ]);
    expect(judge({ mustHaves: [{ anyOf: ["English B2"], kind: "language" }] }, p).blockers).toEqual(
      [],
    );
    expect(
      judge({ mustHaves: [{ anyOf: ["German C1", "English C2"], kind: "language" }] }, p).blockers,
    ).toEqual([]);
  });
});

describe("languageStatus", () => {
  const spoken = spokenLanguages(
    "Deutsch: Muttersprache, Englisch: verhandlungssicher C1, Polnisch B1",
  );

  it("compares the language and its level", () => {
    expect(languageStatus("German C1", spoken)).toBe("met");
    expect(languageStatus("Sehr gute Englischkenntnisse", spoken)).toBe("met");
    expect(languageStatus("English C2", spoken)).toBe("partial");
    expect(languageStatus("Polish C1", spoken)).toBe("missing");
    expect(languageStatus("French", spoken)).toBe("missing");
  });

  it("leaves what it can't read to the model", () => {
    expect(languageStatus("Klingon", spoken)).toBeNull();
    expect(languageStatus("German C1", spokenLanguages(""))).toBeNull();
  });
});
