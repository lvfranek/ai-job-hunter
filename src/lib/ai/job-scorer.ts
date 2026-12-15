import { z } from "zod";
import { CHANCES, REQUIREMENT_KINDS, REQUIREMENT_STATUSES, type Requirement } from "@/lib/chance";
import { generateJson, SCORING_MODEL, type GenerateOptions } from "@/lib/openrouter";
import { runWithConcurrency } from "@/lib/pipeline/concurrency";
import { normalizeBlockText } from "@/lib/text-format";
import {
  namesOfficePresence,
  onlyHomeOfficePossible,
  ARRANGEMENTS,
  checkBlockers,
  computeChance,
  dealbreakerItems,
  CONTRACT_FORMS,
  DEGREES,
  LEVELS,
  normalizeRequirements,
  TASK_FITS,
  toCandidate,
  WORK_TIMES,
  type Candidate,
  type ChanceResult,
  languageStatus,
  type MustHave,
  type PostingFacts,
  spokenLanguages,
  verifyRequirements,
  type WorkArrangement,
} from "@/lib/scoring-rules";
import type { Home, PlacePoints } from "@/lib/geo/distance";
import {
  isRemoteLocation,
  resolveCities,
  resolveJobPlaces,
  type PlaceIndex,
} from "@/lib/geo/places";
import type { DbJob, Preferences } from "@/lib/types";

export type { ChanceResult } from "@/lib/scoring-rules";

// Scoring runs in three steps:
//   1. READ (model): each posting is read on its own, in full, without the
//      candidate's profile — must-haves and nice-to-haves, years, degree,
//      work model, where remote work is allowed … The posting's text wins over
//      any label. The answer is kept per job (jobs.facts), so a change of
//      preferences doesn't read every posting again.
//   2. RULE OUT (code, scoring-rules.ts): the facts against the preferences.
//      Anything that rules the job out makes it Low — no further AI call.
//   3. MATCH (model): only for jobs nothing rules out — the must-haves against
//      the profile, the work against what the candidate has done, and a tier.
//      Code checks the quotes and caps the tier; it can only ever go down.

/** Place data and the candidate's resolved cities, for the distance rule. */
export interface ScoringGeo {
  index: PlaceIndex;
  homes: Home[];
}

/**
 * Version of step 1 — the reading prompt and its answer. A job whose stored
 * facts are from another version is read again; bump it when the prompt or
 * the answer's shape changes.
 */
export const FACTS_VERSION = 1;

// The whole posting is read: requirements and the workplace are often at the
// very end, after the company blurb. Only a runaway posting is cut.
const MAX_DESCRIPTION_CHARS = 12_000;

export function prepareDescription(text: string | null): string {
  if (!text?.trim()) return "(no description available)";
  const clean = normalizeBlockText(text);
  return clean.length <= MAX_DESCRIPTION_CHARS
    ? clean
    : `${clean.slice(0, MAX_DESCRIPTION_CHARS)} …[cut]`;
}

// ---- step 1: reading the posting ----------------------------------------------

const MustHaveAnswer = z.object({
  any_of: z.array(z.string()),
  kind: z.enum(REQUIREMENT_KINDS),
});

const PostingRead = z.object({
  job_id: z.string(),
  role_summary: z.string(),
  tasks: z.array(z.string()),
  must_have: z.array(MustHaveAnswer),
  nice_to_have: z.array(z.string()),
  min_years: z.number().nullable(),
  seniority: z.enum(LEVELS),
  degree_required: z.enum(DEGREES),
  degree_alternative: z.boolean(),
  work_model: z.enum([...ARRANGEMENTS, "unknown"]),
  remote_certain: z.boolean(),
  office_days_per_week: z.number().nullable(),
  work_model_quote: z.string().nullable(),
  remote_countries: z.array(z.string()),
  residence_required_in: z.array(z.string()),
  work_locations: z.array(z.string()),
  contract_form: z.enum(CONTRACT_FORMS),
  work_time: z.enum([...WORK_TIMES, "unknown"]),
});

/** What step 1 read out of one posting — facts only, nothing about the candidate. */
export type PostingRead = z.infer<typeof PostingRead>;

const ReadAnswer = z.object({ postings: z.array(PostingRead) });

function buildReadPrompt(jobs: DbJob[]): string {
  return `You read job postings from the German-speaking job market and report what
each one says, as facts. You know nothing about any candidate and judge
nobody. Be literal and consistent: the same posting must always get the same
answer. Postings can be for any profession. Read the whole text: requirements
and the workplace are often near the end. What the TEXT says always wins over
the title or the board's location label.

Most postings are in German, some in English. "Dein Profil", "Das bringst du
mit", "Anforderungen", "Voraussetzungen", "Your profile", "What you bring",
"Requirements" list requirements. "Deine Aufgaben", "Your tasks" list tasks.
"Wir bieten", "Benefits" list neither.

For each posting report:

- role_summary: ONE English sentence, at most 25 words, saying what the person
  concretely does all day and in which field — not the title. Name the field
  precisely: "tests metal and plastic samples in a materials lab" (not
  "QA tester"), "trains and evaluates machine-learning models on company data"
  (not "AI developer"), "builds web apps that call LLM APIs", "sells software
  to new customers by phone".
- tasks: the main day-to-day tasks, at most 6, short English phrases.
- must_have: every requirement the posting makes MANDATORY, at most 10, in the
  order the posting lists them. A requirement is mandatory unless it is marked
  optional ("idealerweise", "von Vorteil", "wünschenswert", "gerne",
  "ein Plus", "nice to have", "optional", "bonus"); a plain list under
  "Dein Profil" / "Requirements" is mandatory, including "sehr gute
  Kenntnisse", "fundierte Erfahrung", "sicherer Umgang", "must", "zwingend".
  Leave out years of experience (that is min_years), a bare degree level
  ("abgeschlossenes Studium", "Hochschulabschluss" — that is
  degree_required) and soft skills (communication, teamwork, reliability,
  Belastbarkeit, Teamfähigkeit, Eigeninitiative, Motivation …). A NAMED
  training or subject stays a must-have ("Ausbildung als
  Steuerfachangestellte/r", "Studium der Informatik").
  ONE line of the posting that offers alternatives is ONE entry, never
  several: "Java oder Kotlin" → ["Java", "Kotlin"]; "Vue.js oder React" →
  ["Vue.js", "React"]; "Ausbildung als Steuerfachangestellte/r oder
  Weiterbildung zum Bilanzbuchhalter" → ["Steuerfachangestellte/r",
  "Bilanzbuchhalter"]; "React, Angular oder ein vergleichbares Framework" →
  ["React", "Angular", "comparable frontend framework"]. Only "oder" / "or"
  / "bzw." / "alternativ" make alternatives: "React und TypeScript", "React,
  TypeScript", "React & TypeScript" are separate must-haves, one entry each.
  Each entry:
    - any_of: the requirement, or its alternatives. Keep the posting's own term
      for tools, technologies, products and certificates ("SAP S/4HANA",
      "Kubernetes", "Staplerschein"); otherwise a short English phrase of at
      most 6 words ("Customer service experience", "Machine-learning model
      training", "Data engineering pipelines").
    - kind: "language" for a spoken language ("German C1"); "qualification"
      for a licence, state exam or registration ("Führerschein Klasse C");
      "skill" for everything else.
- nice_to_have: the optional requirements, at most 8, short phrases.
- min_years: the minimum years of professional experience REQUIRED, as a
  number: "3+ years" → 3, "3-5 Jahre" → 3, "mindestens 2 Jahre" → 2,
  "mehrjährige Erfahrung" / "several years" → 3, "langjährige Erfahrung" /
  "many years" → 5, "erste Berufserfahrung" / "first experience" → 1. When
  the posting asks years in one field ("3 Jahre Data Engineering"), report
  them all the same. null when it names none; years under nice-to-have don't
  count.
- seniority: the level the posting asks for. "senior" when the title says
  Senior, Lead, Principal, Staff, Head of, Leiter, Architekt; or 5+ years are
  required; or it asks for leading people, "Architekturverantwortung",
  "fachliche Führung", "Expertenwissen", "tiefgreifende Expertise". "mid"
  for roughly 2-4 years without senior wording; "Ownership", "Verantwortung
  für …", "eigenständig" alone are not senior. "junior" for Berufseinsteiger,
  Absolventen, entry level, 0-1 years, or no experience requirement at all.
  "(Junior/Senior)" in the title: judge by the requirements.
- degree_required: the lowest formal degree level the posting makes mandatory:
  "none" if it names none or only as a nice-to-have; "ausbildung" for a
  completed vocational training; "bachelor" for "abgeschlossenes Studium",
  "Hochschulabschluss", "Bachelor", "degree"; "master" for "Master", "Diplom
  (Uni)"; "phd" for "Promotion", "PhD".
- degree_alternative: true when the posting accepts something instead of the
  degree ("oder vergleichbare Qualifikation", "oder entsprechende
  Berufserfahrung", "or equivalent experience", "Quereinsteiger willkommen");
  false otherwise, and false when degree_required is "none".
- work_model, as the TEXT describes it:
    - "onsite": home office ruled out or the work is fully at a site —
      "Remote-Arbeit nicht möglich", "komplett vor Ort", "100 % vor Ort",
      "on-site position", work that can only be done there (a lab, a shop
      floor, patients, a warehouse).
    - "hybrid": a fixed or regular office presence — "3 Tage im Büro",
      "2 Tage Homeoffice pro Woche", "bis zu 50 % mobiles Arbeiten",
      "nur freitags Homeoffice", "tageweise Homeoffice", "regelmäßig vor Ort",
      "Office-first", "hybrid", "mindestens 2 Tage am Standort".
    - "remote": the work can be done from home with no fixed office days —
      "100 % remote", "fully remote", "ortsunabhängig", and also the vague
      "Homeoffice möglich", "mobiles Arbeiten möglich", "Home Office" as a
      benefit, "bis zu 95 % mobil". An office address next to it doesn't
      change that; a few team events a year don't either.
    - "unknown": the text says nothing about where the work happens.
- remote_certain: for "remote" only: true when the text clearly says fully
  remote ("100 % remote", "fully remote", "ortsunabhängig", "komplett aus dem
  Homeoffice", "remote-first"); false when it only says home office or mobile
  work is possible or offered. false for every other work_model.
- office_days_per_week: the fixed office days per week the text names
  ("3 Tage im Büro" → 3, "2 Tage Homeoffice" in a 5-day week → 3, "nur
  freitags Homeoffice" → 4, "bis zu 50 % mobil" → 2.5); null when none are
  named.
- work_model_quote: the words of the posting that decide work_model, at most
  15 words, copied exactly; null for "unknown".
- remote_countries: ISO country codes remote work is limited to, when the text
  limits it: "Remote innerhalb Österreichs" → ["AT"], "remote from Germany" /
  "deutschlandweit" → ["DE"], "remote in DACH" → ["DE","AT","CH"],
  "EU-wide" → []. [] when no limit is named.
- residence_required_in: cities or regions a remote worker must live in or
  near, when the text demands it ("Wohnsitz in Berlin erforderlich", "you must
  live within commuting distance of Munich" → ["Berlin"], ["München"]).
  [] otherwise.
- work_locations: the cities or towns the job is worked from, as the posting
  names them. Several when it can be done at any of them ("Standort Hamburg,
  Berlin oder Köln wählbar"). When the job has office days or is on site and
  the posting names no other office, the company's address (often at the end:
  "Musterstraße 1, 93055 Regensburg") is the workplace — list it. Leave out
  branches merely mentioned. The board's location field is given as
  "location" when known. [] if fully remote or no place is named.
- contract_form: the position itself, not experience it asks for
  ("Erfahrung aus einem Werkstudentenjob" is still "regular"):
  "werkstudent", "ausbildung", "studium" (duales Studium), "praktikum",
  "freelance", or "regular" for ordinary employment.
- work_time: "fulltime" (Vollzeit), "parttime" (Teilzeit), "both" (either is
  offered), "minijob", or "unknown".

Answer with one JSON object, one entry per posting under "postings".

## Postings
${JSON.stringify(
  jobs.map((j) => ({
    id: j.id,
    title: j.title,
    company: j.company,
    ...(j.location ? { location: j.location } : {}),
    description: prepareDescription(j.description),
  })),
)}`;
}

// Five postings read come to ~1.5k tokens, five matches to less. The limits
// leave room for long postings, and keep a runaway answer cheap.
const READ_MAX_TOKENS = 5000;
const MATCH_MAX_TOKENS = 3000;
// Temperature 0 and a fixed seed: the same posting should get the same answer.
const SEED = 7;

/** Step 1 for up to one chunk of jobs, in one AI call. */
export async function readPostings(
  jobs: DbJob[],
  options: Pick<GenerateOptions, "onUsage" | "signal"> = {},
): Promise<PostingRead[]> {
  if (jobs.length === 0) return [];
  const answer = await generateJson(buildReadPrompt(jobs), ReadAnswer, {
    model: SCORING_MODEL,
    temperature: 0,
    seed: SEED,
    maxTokens: READ_MAX_TOKENS,
    ...options,
  });
  const ids = new Set(jobs.map((j) => j.id));
  return answer.postings.filter((p) => ids.has(p.job_id));
}

/** The stored facts of a job, if they are from the current reading step. */
export function cachedRead(job: DbJob): PostingRead | null {
  if (job.facts_version !== FACTS_VERSION || !job.facts) return null;
  const parsed = PostingRead.safeParse({ ...(job.facts as object), job_id: job.id });
  return parsed.success ? parsed.data : null;
}

const MAX_LIST = 10;
const shortList = (items: string[], max = MAX_LIST) =>
  items
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, max);

/**
 * What step 1 read → the facts the rules work with. The work model the text
 * names wins; office days always make it hybrid. A board location of "Home
 * Office" says remote only when the text says nothing.
 */
export function toPostingFacts(
  read: PostingRead,
  job: Pick<DbJob, "title" | "description"> & { location?: string | null },
  locate: (cities: string[]) => PlacePoints[] = () => [],
  locateResidence: (cities: string[]) => PlacePoints[] = () => [],
): PostingFacts {
  let arrangement: WorkArrangement | null = read.work_model === "unknown" ? null : read.work_model;
  let remoteCertain = read.remote_certain;
  const officeDays = read.office_days_per_week ?? 0;
  if (arrangement === "remote" && officeDays >= 1) arrangement = "hybrid";
  // The model reads "Büro in Hamburg, Homeoffice möglich" as hybrid despite
  // the prompt, sometimes with office days it made up. When the words it
  // quotes as proof only say home office is possible, and the posting names
  // no office days anywhere, it is remote — not certain.
  if (
    read.work_model === "hybrid" &&
    read.work_model_quote &&
    onlyHomeOfficePossible(read.work_model_quote) &&
    !namesOfficePresence([job.title, job.description].filter(Boolean).join("\n"))
  ) {
    arrangement = "remote";
    remoteCertain = false;
  }
  if (arrangement === null && isRemoteLocation(job.location)) {
    arrangement = "remote";
    remoteCertain = false;
  }
  const mustHaves = read.must_have
    .map((m) => ({ anyOf: shortList(m.any_of, 6), kind: m.kind }))
    .filter((m) => m.anyOf.length > 0)
    .slice(0, MAX_LIST);
  const workLocations = shortList(read.work_locations, 5);
  return {
    title: job.title,
    level: read.seniority,
    requiredYears: read.min_years !== null && read.min_years > 0 ? read.min_years : null,
    arrangement,
    remoteCertain: arrangement === "remote" ? remoteCertain : undefined,
    remoteCountries: shortList(read.remote_countries, 5).map((c) => c.toUpperCase()),
    residencePlaces: locateResidence(shortList(read.residence_required_in, 3)),
    degreeRequired: read.degree_required,
    degreeAlternative: read.degree_alternative,
    contractForm: read.contract_form,
    workTime: read.work_time === "unknown" ? null : read.work_time,
    taskFit: null,
    mustHaves,
    requirements: [],
    dealbreaker: null,
    proposedChance: null,
    descriptionChars: job.description?.trim().length ?? 0,
    workLocations,
    places: locate(workLocations),
  };
}

// ---- step 3: matching against the profile -----------------------------------

const LEVEL_LABELS: Record<string, string> = {
  junior: "junior / entry level",
  mid: "mid-level",
  senior: "senior / lead",
};

function orNone(value: string | null | undefined, fallback: string): string {
  return value?.trim() || fallback;
}

function candidateProfile(preferences: Preferences): string {
  return `Level: ${LEVEL_LABELS[preferences.level] ?? "mid-level"}
Years in the kind of work they are looking for: ${preferences.relevant_experience_years ?? "not stated"}
What they bring — strong (tools, experience, degrees, licences): ${orNone(preferences.own_skills, "not listed")}
What they bring — basics: ${orNone(preferences.basic_skills, "none listed")}
Anything not in these two lists, they can't do.
Spoken languages: ${orNone(preferences.spoken_languages, "not stated")}

Dealbreakers — what they never want:
${
  dealbreakerItems(preferences.dealbreakers)
    .map((item, i) => `${i + 1}. ${item}`)
    .join("\n") || "None listed."
}`;
}

interface MatchInput {
  job: DbJob;
  read: PostingRead;
  facts: PostingFacts;
}

function buildMatchPrompt(items: MatchInput[], preferences: Preferences): string {
  // Languages the code can check (verifyRequirements) never reach the model:
  // it has mixed up German and English levels before.
  const spoken = spokenLanguages(preferences.spoken_languages);
  const forModel = (m: MustHave) =>
    m.kind !== "language" || m.anyOf.every((l) => languageStatus(l, spoken) === null);
  return `You compare job postings with ONE candidate's profile, on the German job
market. Each posting has already been read for you: its role, tasks and
numbered must-haves. Be strict and literal: the candidate decides where to
apply from your answer, and an over-optimistic answer costs them a wasted
application. The candidate can work in any profession — read their profile
for what it says. Job titles say little: judge the work.

## The candidate
${candidateProfile(preferences)}

## For each posting, report

- requirements: one entry per numbered must-have, with its number as "index":
    - status, judged ONLY from the profile above:
        - "met": the strong list names it, a synonym, a translation or a
          more specific entry of it (React.js ↔ React, Postgres ↔
          PostgreSQL, AI Agents ↔ KI-Agenten, Kundenberatung ↔ customer
          service, "Python" for "a programming language"). For alternatives
          ("Java or Kotlin") one of them is enough.
        - "partial": only a basic or neighbouring version — listed under
          "basics", a closely related entry (Vue for React), a language one
          level below the one asked for.
        - "missing": neither list covers it. Anything not in the lists the
          candidate can't do; being able to learn it is NOT evidence. A
          missing must-have rules the job out, so check synonyms and
          translations carefully before answering "missing".
      A general requirement ("Software engineering", "Kundenberatung") is
      judged against the WHOLE profile, across languages (German ↔ English).
      A requirement in a neighbouring but different field is NOT met by
      shared words: "Machine-learning model training" is not met by
      "LLM integration"; "Data engineering pipelines" is not met by "SQL";
      "Materials testing" is not met by "Test automation".
    - evidence: for "met" and "partial", the profile entry that proves it,
      copied exactly as listed, at most 8 words; null for "missing". Code
      checks every quote word for word: a quote that isn't in the profile
      counts as missing.
    - specific: true for a concretely named tool, technology, product,
      certificate or degree; false for a general ability or kind of
      experience.
    - core: true for the 2-4 requirements the role is built around.
    - everyday: true only for skills practically every applicant has —
      MS Office, Word, Excel basics, Teams, Outlook, e-mail, internet,
      "PC-Kenntnisse". These are never a gap: status "met". false for
      everything else.
Years of experience, level, degree, location and contract are checked
separately — do not judge them here, and leave them out of chance and
biggest_gap.

- task_fit: the role summary and tasks against what the candidate has done
  (strong list first, then basics):
    - "same": the same kind of work in the same field.
    - "adjacent": neighbouring work their entries clearly prepare them for.
    - "different": another field or kind of work, even when some words are
      the same.
- biggest_gap: the single biggest skill or work gap, as a short English
  phrase ("No Kubernetes experience", "Different field: data science", "Only
  basics in Docker"). A missing must-have always comes first ("Missing
  must-have: Kubernetes"). Never empty: if everything fits, name the weakest
  point.
- chance, from the must-haves and task_fit only:
    - "low": any must-have missing, or task_fit "different".
    - "very_good": EVERY must-have met and task_fit "same".
    - "good": every must-have at least partly met; task_fit "same" or
      "adjacent".
    - "fair": every must-have at least partly met, but several only partly,
      or neighbouring work with gaps.
  Nice-to-haves never make a job "low"; missing several may lower it one
  step at most.
- reasoning: ONE English sentence, at most 25 words, addressing the
  candidate as "you": what fits best. No verdict; the gap goes in
  biggest_gap.
- main_activity: what the person spends most of their working time doing,
  at most 6 words ("building web applications", "calling new customers",
  "testing material samples in a lab").
- dealbreakers: one entry per numbered dealbreaker of the candidate, with
  its number as "index" and "applies": true only when the main activity or
  the job's field IS that dealbreaker — someone refusing it would turn this
  job down. Judge each one on its own words: building features with or for
  customers, supporting or talking to customers is NOT acquisition or
  sales; a company that sells products doesn't make the job sales. false for
  most jobs. [] when the candidate listed none.

Answer with one JSON object, one entry per posting under "postings".

## Postings
${JSON.stringify(
  items.map(({ job, read, facts }) => ({
    id: job.id,
    title: job.title,
    role: read.role_summary,
    tasks: read.tasks,
    must_haves: (facts.mustHaves ?? []).flatMap((m, i) =>
      forModel(m)
        ? [
            {
              index: i + 1,
              requirement: m.anyOf.join(" or "),
              ...(m.kind === "language" ? { kind: "language" } : {}),
            },
          ]
        : [],
    ),
    nice_to_haves_do_not_count: read.nice_to_have.slice(0, 8),
  })),
)}`;
}

const RequirementMatch = z.object({
  index: z.number(),
  status: z.enum(REQUIREMENT_STATUSES),
  evidence: z.string().nullable(),
  specific: z.boolean(),
  core: z.boolean(),
  everyday: z.boolean(),
});

const PostingMatch = z.object({
  job_id: z.string(),
  requirements: z.array(RequirementMatch),
  task_fit: z.enum(TASK_FITS),
  biggest_gap: z.string(),
  chance: z.enum(CHANCES),
  reasoning: z.string(),
  main_activity: z.string(),
  dealbreakers: z.array(z.object({ index: z.number(), applies: z.boolean() })),
});

export type PostingMatch = z.infer<typeof PostingMatch>;

const MatchAnswer = z.object({ postings: z.array(PostingMatch) });

/** Step 3 for jobs nothing ruled out, in one AI call. */
export async function matchPostings(
  items: MatchInput[],
  preferences: Preferences,
  options: Pick<GenerateOptions, "onUsage" | "signal"> = {},
): Promise<PostingMatch[]> {
  if (items.length === 0) return [];
  const answer = await generateJson(buildMatchPrompt(items, preferences), MatchAnswer, {
    model: SCORING_MODEL,
    temperature: 0,
    seed: SEED,
    maxTokens: MATCH_MAX_TOKENS,
    ...options,
  });
  return answer.postings;
}

const DealbreakerCheck = z.object({ main_work: z.string(), is_dealbreaker: z.boolean() });

/**
 * A second look at a dealbreaker the match step says a job hits, with the
 * posting's own text and nothing else to think about. In a batch the model
 * once saw "Kundenakquise" in a developer job "built together with
 * customers"; asked on its own, it doesn't. Only the few hits get this call.
 */
export async function confirmDealbreaker(
  job: DbJob,
  dealbreaker: string,
  options: Pick<GenerateOptions, "onUsage" | "signal"> = {},
): Promise<boolean> {
  const answer = await generateJson(
    `A candidate never wants a job whose main work or field is: "${dealbreaker}".

Read the job posting below. First say in at most 8 English words what the
person spends most of their working time doing (main_work). Then decide
is_dealbreaker: true only if that main work or the job's field IS "${dealbreaker}".
Working on features with or for customers, supporting customers or talking
to them is not sales or acquisition; a company that sells things doesn't
make every job there sales.

Job title: ${job.title}
Posting:
${prepareDescription(job.description)}`,
    DealbreakerCheck,
    { model: SCORING_MODEL, temperature: 0, seed: SEED, maxTokens: 200, ...options },
  );
  return answer.is_dealbreaker;
}

/** The model's checks of the numbered must-haves → the checklist, in the posting's order. */
export function toRequirements(facts: PostingFacts, match: PostingMatch): Requirement[] {
  const byIndex = new Map(match.requirements.map((r) => [r.index, r]));
  return normalizeRequirements(
    (facts.mustHaves ?? []).map((m, i) => {
      const checked = byIndex.get(i + 1);
      return {
        text: m.anyOf.join(" or "),
        kind: m.kind,
        // A must-have the model skipped is not proven.
        status: checked?.status ?? "missing",
        evidence: checked?.evidence ?? null,
        specific: checked?.specific ?? true,
        core: checked?.core ?? false,
        ...(checked?.everyday ? { everyday: true } : {}),
      };
    }),
  );
}

const sentence = (text: string) => {
  const t = text.trim().replace(/[.\s]+$/, "");
  return t ? `${t}.` : "";
};

function withGap(reasoning: string, gap: string): string {
  const g = gap.trim().replace(/[.\s]+$/, "");
  return [sentence(reasoning), g ? `Biggest gap: ${g}.` : ""].filter(Boolean).join(" ");
}

/** A job step 2 ruled out: Low, with the first blocker as the biggest gap. */
export function blockedResult(
  job: Pick<DbJob, "id">,
  read: PostingRead,
  facts: PostingFacts,
  candidate: Candidate,
): ChanceResult {
  const checked = checkBlockers(facts, candidate);
  // Only what the code checked for sure; the rest was never compared.
  const requirements = (facts.mustHaves ?? []).flatMap((m): Requirement[] => {
    const text = m.anyOf.join(" or ");
    if (m.kind === "language") {
      const statuses = m.anyOf.map((l) => languageStatus(l, candidate.languages));
      const status = statuses.includes("met")
        ? "met"
        : statuses.includes("partial")
          ? "partial"
          : statuses.every((st) => st === "missing")
            ? "missing"
            : null;
      return status ? [{ text, kind: m.kind, status, specific: false }] : [];
    }
    return [];
  });
  return {
    job_id: job.id,
    chance: "low",
    requirements,
    downgrades: checked.downgrades,
    distance_km: checked.distanceKm,
    work_location: workLocationOf(facts, checked.workLocation),
    work_arrangement: facts.arrangement,
    blocker: checked.blockers.join("; "),
    reasoning: withGap(read.role_summary, checked.blockers[0] ?? ""),
  };
}

function workLocationOf(facts: PostingFacts, measured: string | null): string | null {
  // Shown on every job card, even when no distance was measured.
  return (
    measured ??
    facts.places[0]?.label ??
    facts.workLocations[0] ??
    (facts.arrangement === "remote" ? "Remote" : null)
  );
}

/** The first of the candidate's dealbreakers the model says applies, in their own words. */
function hitDealbreaker(match: PostingMatch, candidate: Candidate): string | null {
  const items = candidate.dealbreakerItems;
  const hit = match.dealbreakers.find((d) => d.applies && items[d.index - 1]);
  return hit ? items[hit.index - 1] : null;
}

/**
 * The biggest gap: a must-have the profile doesn't cover always comes first,
 * as the code checked it — the model may have counted it as met.
 */
function gapOf(requirements: Requirement[], modelGap: string): string {
  const missing = requirements.filter((r) => r.status === "missing" && r.kind !== "language");
  return missing.length > 0
    ? `Missing must-have: ${missing.map((r) => r.text).join(", ")}`
    : modelGap;
}

/** A matched job: the checked checklist, the rules' caps and the model's proposal → the tier. */
export function matchedResult(
  job: Pick<DbJob, "id">,
  facts: PostingFacts,
  match: PostingMatch,
  candidate: Candidate,
): ChanceResult {
  const requirements = verifyRequirements(toRequirements(facts, match), candidate);
  const full: PostingFacts = {
    ...facts,
    requirements,
    taskFit: match.task_fit,
    dealbreaker: hitDealbreaker(match, candidate),
    proposedChance: match.chance,
  };
  const verdict = computeChance(full, candidate);
  return {
    job_id: job.id,
    chance: verdict.chance,
    requirements,
    downgrades: verdict.downgrades,
    distance_km: verdict.distanceKm,
    work_location: workLocationOf(full, verdict.workLocation),
    work_arrangement: full.arrangement,
    blocker: verdict.blockers.length > 0 ? verdict.blockers.join("; ") : null,
    reasoning: withGap(match.reasoning, gapOf(requirements, match.biggest_gap)),
  };
}

// ---- the whole thing, per chunk ------------------------------------------------

// Five postings per call: the full texts (~1-3k tokens each) and their
// answers stay well inside the request timeout, and a chunk that fails costs
// five jobs, not twenty-five.
export const CHUNK_SIZE = 5;

export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/** Step 1's answer → facts, with the job's places resolved when place data is at hand. */
export function factsFor(
  job: Pick<
    DbJob,
    "title" | "description" | "location" | "postal_code" | "country_code" | "latitude" | "longitude"
  >,
  read: PostingRead,
  geo: ScoringGeo | null,
): PostingFacts {
  return toPostingFacts(
    read,
    job,
    (cities) => (geo ? resolveJobPlaces(geo.index, job, cities) : []),
    (cities) => (geo ? resolveCities(geo.index, cities) : []),
  );
}

/**
 * Steps 2 and 3 for one posting, without any AI call: what step 1 read and,
 * for a job nothing rules out, step 3's answer → the stored result. null when
 * the job still needs step 3.
 */
export function judgePosting(
  job: Parameters<typeof factsFor>[0] & Pick<DbJob, "id">,
  read: PostingRead,
  match: PostingMatch | null,
  candidate: Candidate,
  geo: ScoringGeo | null = null,
): ChanceResult | null {
  const facts = factsFor(job, read, geo);
  if (checkBlockers(facts, candidate).blockers.length > 0) {
    return blockedResult(job, read, facts, candidate);
  }
  return match ? matchedResult(job, facts, match, candidate) : null;
}

export interface ChunkScore {
  results: ChanceResult[];
  /** Facts step 1 read fresh in this chunk — the caller stores them on the job. */
  read: PostingRead[];
  /** Step 3's raw answers, before the checks (the evaluation compares them). */
  matches: PostingMatch[];
}

/**
 * All three steps for one chunk of jobs (<= CHUNK_SIZE): at most one call to
 * read the postings that have no stored facts yet, and one to match the ones
 * nothing ruled out.
 */
export async function scoreChunk(
  jobs: DbJob[],
  preferences: Preferences,
  geo: ScoringGeo | null = null,
  options: Pick<GenerateOptions, "onUsage" | "signal"> = {},
): Promise<ChunkScore> {
  const candidate = toCandidate(preferences, geo?.homes);
  const cached = new Map<string, PostingRead>();
  for (const job of jobs) {
    const read = cachedRead(job);
    if (read) cached.set(job.id, read);
  }
  const fresh = await readPostings(
    jobs.filter((j) => !cached.has(j.id)),
    options,
  );
  for (const read of fresh) if (!cached.has(read.job_id)) cached.set(read.job_id, read);

  const results: ChanceResult[] = [];
  const toMatch: MatchInput[] = [];
  for (const job of jobs) {
    const read = cached.get(job.id);
    if (!read) continue; // skipped by the model: stays unscored, the next run retries
    const facts = factsFor(job, read, geo);
    const { blockers } = checkBlockers(facts, candidate);
    if (blockers.length > 0) results.push(blockedResult(job, read, facts, candidate));
    else toMatch.push({ job, read, facts });
  }

  const matches = await matchPostings(toMatch, preferences, options);
  // Every dealbreaker hit gets a second look; one not confirmed doesn't count.
  await Promise.all(
    matches.map(async (match, i) => {
      const item = toMatch.find((t) => t.job.id === match.job_id);
      const hit = hitDealbreaker(match, candidate);
      if (!item || !hit) return;
      if (!(await confirmDealbreaker(item.job, hit, options))) {
        matches[i] = {
          ...match,
          dealbreakers: match.dealbreakers.map((d) => ({ ...d, applies: false })),
        };
      }
    }),
  );
  const byId = new Map(matches.map((m) => [m.job_id, m]));
  for (const item of toMatch) {
    const match = byId.get(item.job.id);
    if (match) results.push(matchedResult(item.job, item.facts, match, candidate));
  }
  return { results, read: fresh, matches };
}

export interface ScoreJobsOptions extends Pick<GenerateOptions, "onUsage" | "signal"> {
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Score any number of jobs without storing anything — for the ratings
 * evaluation. The app's own runs go through pipeline/run-score.ts, which
 * stores every chunk as it finishes.
 */
export async function scoreJobs(
  jobs: DbJob[],
  preferences: Preferences,
  geo: ScoringGeo | null,
  options: ScoreJobsOptions = {},
): Promise<ChanceResult[]> {
  const chunks = chunk(jobs, CHUNK_SIZE);
  let done = 0;
  const settled = await runWithConcurrency(chunks, options.concurrency ?? 6, async (part) => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { results } = await scoreChunk(part, preferences, geo, options);
        done += part.length;
        options.onProgress?.(done, jobs.length);
        return results;
      } catch (error) {
        lastError = error;
      }
    }
    done += part.length;
    options.onProgress?.(done, jobs.length);
    throw lastError;
  });
  return settled.flatMap((s) => {
    if (s.status === "fulfilled") return s.value;
    console.error(`\nA chunk failed: ${String(s.reason)}`);
    return [];
  });
}
