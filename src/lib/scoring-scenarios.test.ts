import { describe, expect, it } from "vitest";
import { judgePosting, type PostingMatch, type PostingRead } from "./ai/job-scorer";
import data from "./geo/places-dach.json";
import { buildPlaceIndex, resolveHomes } from "./geo/places";
import { toCandidate, type CandidatePreferences } from "./scoring-rules";

// End to end through everything but the model: a model answer goes through
// the evidence check, the remote check, the real place data and the rules.
// The profile is a real one — remote or hybrid near Oldenburg or Bremen.

const index = buildPlaceIndex(data);

const prefs: CandidatePreferences = {
  remote_ok: true,
  hybrid_ok: true,
  onsite_ok: true,
  excluded_employment_types: ["werkstudent", "praktikum", "ausbildung"],
  work_time_models: [],
  relevant_experience_years: 2,
  level: "junior",
  dealbreakers: "Kundenakquise, Vertrieb",
  own_skills:
    "React, Next.js, TypeScript, JavaScript, Python, Django, Tailwind, Git, Supabase, " +
    "Full Stack Entwickler",
  basic_skills: "n8n, Docker",
  spoken_languages: "Deutsch: Muttersprache C2, Englisch: Verhandlungssicher C1",
};

const { homes } = resolveHomes(index, [
  { place: "Oldenburg", radius_km: 25 },
  { place: "Bremen", radius_km: 25 },
]);
const candidate = toCandidate(prefs, homes);

const tsRequirements = [
  { text: "TypeScript", kind: "skill", status: "met", evidence: "TypeScript" },
  { text: "React", kind: "skill", status: "met", evidence: "React" },
  { text: "Next.js", kind: "skill", status: "met", evidence: "Next.js" },
  { text: "Deutsch C1", kind: "language", status: "met", evidence: "Deutsch: Muttersprache" },
];

interface Answer {
  requirements?: Array<{ text: string; kind: string; status: string; evidence: string | null }>;
  required_years?: number | null;
  posting_level?: "junior" | "mid" | "senior";
  task_fit?: "same" | "adjacent" | "different";
  work_arrangement?: "remote" | "hybrid" | "onsite" | "unknown";
  remote_certain?: boolean;
  office_days_per_week?: number | null;
  work_model_quote?: string | null;
  work_locations?: string[];
}

/** What both AI steps would answer, built from one flat description of the posting. */
function score(
  posting: { title: string; description: string; location?: string | null },
  answer: Answer,
) {
  const job = {
    id: "1",
    title: posting.title,
    description: posting.description,
    location: posting.location ?? null,
    postal_code: null,
    country_code: null,
    latitude: null,
    longitude: null,
  };
  const requirements = answer.requirements ?? tsRequirements;
  const read: PostingRead = {
    job_id: "1",
    role_summary: "Builds web frontends.",
    tasks: [],
    must_have: requirements.map((r) => ({
      any_of: [r.text],
      kind: r.kind as PostingRead["must_have"][number]["kind"],
    })),
    nice_to_have: [],
    min_years: answer.required_years === undefined ? 1 : answer.required_years,
    seniority: answer.posting_level ?? "junior",
    degree_required: "none",
    degree_alternative: false,
    work_model: answer.work_arrangement ?? "hybrid",
    remote_certain: answer.remote_certain ?? true,
    office_days_per_week: answer.office_days_per_week ?? null,
    work_model_quote: answer.work_model_quote ?? null,
    remote_countries: [],
    residence_required_in: [],
    work_locations: answer.work_locations ?? [],
    contract_form: "regular",
    work_time: "fulltime",
  };
  const match: PostingMatch = {
    job_id: "1",
    requirements: requirements.map((r, i) => ({
      index: i + 1,
      status: r.status as PostingMatch["requirements"][number]["status"],
      evidence: r.evidence,
      specific: true,
      core: false,
      everyday: false,
    })),
    task_fit: answer.task_fit ?? "same",
    main_activity: "building web frontends",
    dealbreakers: [],
    biggest_gap: "",
    chance: "very_good",
    reasoning: "",
  };
  return judgePosting(job, read, match, candidate, { index, homes })!;
}

const text = (extra: string) => `${extra}\n${"Wir bauen Software für unsere Kunden. ".repeat(20)}`;

describe("hybrid work near your cities", () => {
  it("rates a hybrid job in Bremen Very good", () => {
    const out = score(
      { title: "Frontend Developer", description: text("2 Tage Büro"), location: "Bremen" },
      {},
    );
    expect(out.chance).toBe("very_good");
    expect(out.work_location).toBe("Bremen");
    expect(out.distance_km).toBe(0);
  });

  it("accepts the town next door", () => {
    const out = score(
      {
        title: "Frontend Developer",
        description: text("Hybrid"),
        location: "28755 Bremen-Vegesack",
      },
      {},
    );
    expect(out.chance).toBe("very_good");
    const delmenhorst = score(
      { title: "Frontend Developer", description: text("Hybrid"), location: "Delmenhorst" },
      {},
    );
    expect(delmenhorst.chance).toBe("very_good");
    expect(delmenhorst.distance_km).toBeLessThanOrEqual(25);
  });

  it("reads LinkedIn's City, State, Country", () => {
    const out = score(
      {
        title: "Frontend Developer",
        description: text("Hybrid"),
        location: "Oldenburg, Niedersachsen, Deutschland",
      },
      {},
    );
    expect(out.work_location).toBe("Oldenburg");
    expect(out.chance).toBe("very_good");
  });

  it("rates a hybrid job in Hamburg Low and says how far", () => {
    const out = score(
      { title: "Frontend Developer", description: text("Hybrid"), location: "Hamburg" },
      {},
    );
    expect(out.chance).toBe("low");
    expect(out.blocker).toMatch(
      /^Office in Hamburg, \d+ km away – you want within 25 km of Oldenburg or 25 km of Bremen$/,
    );
  });

  it("uses the city the model read when the board gave none", () => {
    const out = score(
      { title: "Frontend Developer", description: text("Hybrid, Standort München") },
      { work_locations: ["München"] },
    );
    expect(out.chance).toBe("low");
    expect(out.work_location).toBe("München");
  });

  it("finds the office from the address in the posting (Regensburg)", () => {
    const out = score(
      {
        title: "Frontend Software Developer (m/w/d) Vollzeit | Vor Ort oder hybrid",
        description: text(
          "Option auf zwei Tage Home-Office pro Woche.\n" +
            "Telefon: +49 (0)941 660 800\n" +
            "Hallo Welt! GmbH Bruderwöhrdstraße 29 93055 Regensburg Germany",
        ),
      },
      // The model once answered "Hamburg" here — a city the posting never names.
      { work_locations: ["Hamburg"] },
    );
    expect(out.work_location).toBe("Regensburg");
    expect(out.chance).toBe("low");
    expect(out.blocker).toMatch(/^Office in Regensburg, \d{3} km away/);
  });

  it("rates a Saarbrücken job Low when only the model knows the city", () => {
    const out = score(
      {
        title: "Frontend-Entwickler:in (m/w/d)",
        description: text(
          "Ansässig im Science Park der Universität des Saarlandes. Bis zu drei Tage Homeoffice.",
        ),
      },
      { work_locations: ["Saarbrücken"] },
    );
    expect(out.work_location).toBe("Saarbrücken");
    expect(out.chance).toBe("low");
    expect(out.blocker).toMatch(/^Office in Saarbrücken, \d{3} km away/);
  });

  it("doesn't hold back a hybrid job whose location is unknown, but says so", () => {
    const out = score({ title: "Frontend Developer", description: text("Hybrid") }, {});
    expect(out.chance).toBe("very_good");
    expect(out.downgrades).toEqual(["Location unknown – check the distance yourself"]);
  });

  it("accepts an on-site job in Bremen too — the place decides", () => {
    const out = score(
      { title: "Frontend Developer", description: text("Vor Ort"), location: "Bremen" },
      { work_arrangement: "onsite" },
    );
    expect(out.chance).toBe("very_good");
  });
});

describe("remote work", () => {
  it("rates a clearly remote job anywhere Very good", () => {
    const out = score(
      {
        title: "Frontend Developer (100% remote)",
        description: text("Komplett remote"),
        location: "München",
      },
      { work_arrangement: "remote" },
    );
    expect(out.chance).toBe("very_good");
    expect(out.work_arrangement).toBe("remote");
    expect(out.distance_km).toBeNull();
  });

  it("counts a general home-office mention as remote, but not certain", () => {
    const out = score(
      {
        title: "Frontend Developer",
        description: text("Moderne Büros, Home-Office möglich"),
        location: "München",
      },
      { work_arrangement: "remote", remote_certain: false },
    );
    expect(out.work_arrangement).toBe("remote");
    expect(out.distance_km).toBeGreaterThan(25);
    // Office days in München would be too far: not certain enough for Very good.
    expect(out.chance).toBe("good");
    expect(out.downgrades[0]).toMatch(/^Remote not certain/);
  });

  it("turns a hybrid reading into remote when the quote only says home office is possible", () => {
    const out = score(
      {
        title: "Frontend Developer",
        description: text("Büro in München, Homeoffice möglich"),
        location: "München",
      },
      { work_arrangement: "hybrid", work_model_quote: "Homeoffice möglich" },
    );
    expect(out.work_arrangement).toBe("remote");
    expect(out.blocker).toBeNull();
  });

  it("keeps hybrid when the posting names office days somewhere", () => {
    const out = score(
      {
        title: "Frontend Developer",
        description: text("Homeoffice möglich. 3 Tage im Büro in München."),
        location: "München",
      },
      { work_arrangement: "hybrid", work_model_quote: "Homeoffice möglich" },
    );
    expect(out.work_arrangement).toBe("hybrid");
    expect(out.chance).toBe("low");
  });

  it("makes remote with office days hybrid", () => {
    const out = score(
      {
        title: "Frontend Developer",
        description: text("Moderne Büros, 3 Tage im Büro und 2 Tage Home-Office"),
        location: "München",
      },
      { work_arrangement: "remote", office_days_per_week: 3 },
    );
    expect(out.work_arrangement).toBe("hybrid");
    // Not remote after all, and München is far outside both radii.
    expect(out.chance).toBe("low");
  });
});

describe("judged by the work, honestly", () => {
  it("rates a Python job by its requirements, not by its language", () => {
    const out = score(
      {
        title: "Python Backend Developer (remote)",
        description: text("100% remote"),
        location: null,
      },
      {
        work_arrangement: "remote",
        requirements: [
          { text: "Python", kind: "skill", status: "met", evidence: "Python" },
          { text: "Django", kind: "skill", status: "met", evidence: "Django" },
          { text: "Git", kind: "skill", status: "met", evidence: "Git" },
        ],
      },
    );
    expect(out.chance).toBe("very_good");
  });

  it("doesn't let invented skills make a project manager job Very good", () => {
    const out = score(
      {
        title: "Projektmanager (m/w/d) – remote",
        description: text("100% remote"),
        location: null,
      },
      {
        work_arrangement: "remote",
        task_fit: "adjacent",
        requirements: [
          {
            text: "Projektmanagement",
            kind: "skill",
            status: "met",
            evidence: "Projektmanagement",
          },
          { text: "Budgetplanung", kind: "skill", status: "met", evidence: "Budgetverantwortung" },
          { text: "MS Project", kind: "skill", status: "met", evidence: null },
          {
            text: "Deutsch C1",
            kind: "language",
            status: "met",
            evidence: "Deutsch: Muttersprache",
          },
        ],
      },
    );
    expect(out.requirements.map((r) => r.status)).toEqual(["missing", "missing", "missing", "met"]);
    expect(out.chance).toBe("low");
  });
});
