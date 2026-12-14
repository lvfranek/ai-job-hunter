// The hard part of the chance tier is decided here, not by the model. Scoring
// runs in three steps (ai/job-scorer.ts):
//   1. the model reads the posting and reports facts only — must-haves,
//      years, degree, work model … — without seeing the candidate;
//   2. this file checks those facts against the preferences: anything that
//      rules the job out (blockers) makes it Low, and no further AI call is made;
//   3. only then does the model compare the must-haves with the profile and
//      propose a tier, which the caps here can only ever lower.
//
// Pure module, no server imports: the dashboard imports SCORING_VERSION.

import {
  lowerChance,
  REQUIREMENT_KINDS,
  REQUIREMENT_STATUSES,
  type Chance,
  type Requirement,
  type RequirementKind,
  type RequirementStatus,
} from "@/lib/chance";
import { closestKm, type Home, type PlacePoints } from "@/lib/geo/distance";
import type { Preferences } from "@/lib/types";

/**
 * Version of the scoring logic (prompt + these rules). Every match row stores
 * the version that produced it, and rows from an older version are re-scored on
 * the next run — otherwise a fix here would only ever reach newly scraped jobs.
 * Bump it whenever a change should re-score existing jobs.
 */
export const SCORING_VERSION = 13;

export type WorkArrangement = "remote" | "hybrid" | "onsite";
export type PostingLevel = "junior" | "mid" | "senior";
/** Contract forms the candidate can exclude; "regular" is ordinary employment. */
export type ContractForm =
  "regular" | "werkstudent" | "ausbildung" | "studium" | "freelance" | "praktikum";
/** The contract forms the preferences page can exclude. */
export type ExcludableContract = Exclude<ContractForm, "regular">;
export type WorkTime = "fulltime" | "parttime" | "both" | "minijob";
/** How the posting's day-to-day tasks relate to what the candidate has done and wants to do. */
export type TaskFit = "same" | "adjacent" | "different";
/** Formal education, lowest first. "none" = no formal degree. */
export type Degree = "none" | "ausbildung" | "bachelor" | "master" | "phd";

/** A must-have as the posting states it: met by any one of its options ("Java or Kotlin"). */
export interface MustHave {
  anyOf: string[];
  kind: RequirementKind;
}

/** What the model read out of one posting — facts only, no judgement about the candidate. */
export interface PostingFacts {
  title: string;
  level: PostingLevel | null;
  /** Minimum MANDATORY years of experience, null when the posting names none. */
  requiredYears: number | null;
  /** null when the posting says nothing about where the work happens. */
  arrangement: WorkArrangement | null;
  /**
   * For remote: false when the posting only says home office is possible
   * ("Homeoffice möglich") without ruling out office days. Counted as remote,
   * shown as uncertain.
   */
  remoteCertain?: boolean;
  /** ISO country codes remote work is limited to ("Remote within Austria" → ["AT"]); [] = not limited. */
  remoteCountries?: string[];
  /** Where the posting requires you to live ("Wohnsitz in Berlin"), resolved; [] = anywhere. */
  residencePlaces?: PlacePoints[];
  /** The highest degree the posting requires; null or "none" = none. */
  degreeRequired?: Degree | null;
  /** The posting accepts an alternative to the degree ("oder vergleichbare Qualifikation"). */
  degreeAlternative?: boolean;
  /** The must-haves as the posting states them, before they are checked against the profile. */
  mustHaves?: MustHave[];
  /** The tier the model proposed in step 3; null when it wasn't asked. */
  proposedChance?: Chance | null;
  contractForm: ContractForm | null;
  workTime: WorkTime | null;
  taskFit: TaskFit | null;
  requirements: Requirement[];
  /** The candidate's dealbreaker this posting hits, in the model's words. */
  dealbreaker: string | null;
  /** Length of the stored description — a near-empty posting can't prove a fit. */
  descriptionChars: number;
  /** Cities the model read as where the job is worked from — a fallback for the board's location. */
  workLocations: string[];
  /** Where the job is, resolved on the server (geo/places.ts); [] when unknown. */
  places: PlacePoints[];
}

export interface ChanceResult {
  job_id: string;
  chance: Chance;
  requirements: Requirement[];
  downgrades: string[];
  distance_km: number | null;
  work_location: string | null;
  work_arrangement: WorkArrangement | null;
  blocker: string | null;
  reasoning: string;
}

// ---- reading the model's facts ----------------------------------------------

export const ARRANGEMENTS: WorkArrangement[] = ["remote", "hybrid", "onsite"];
export const LEVELS: PostingLevel[] = ["junior", "mid", "senior"];
export const CONTRACT_FORMS: ContractForm[] = [
  "regular",
  "werkstudent",
  "ausbildung",
  "studium",
  "freelance",
  "praktikum",
];
export const WORK_TIMES: WorkTime[] = ["fulltime", "parttime", "both", "minijob"];
export const TASK_FITS: TaskFit[] = ["same", "adjacent", "different"];

function pick<T extends string>(value: unknown, allowed: T[]): T | null {
  const text = String(value ?? "")
    .toLowerCase()
    .trim();
  return allowed.includes(text as T) ? (text as T) : null;
}

function textOrNull(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text && text.toLowerCase() !== "null" ? text : null;
}

export const MAX_REQUIREMENTS = 8;
const MAX_CORE = 4;
const MAX_REQUIREMENT_CHARS = 60;

// Years of experience are judged from required_years by the experience rule;
// listing them again would count the same gap twice.
// "Erste Berufserfahrung" is the prompt's 1 year; "Erste Erfahrung mit React" is a skill.
const YEARS_REQUIREMENT =
  /\d\s*\+?\s*(?:-\s*\d+\s*)?(?:years?|yrs?|jahre?n?)\b|mehrjährig|langjährig|several years|many years|erste\s+(?:praktische\s+)?berufserfahrung|first (?:professional|work) experience/i;

// Soft skills can't be checked against a CV and only ever count against the
// candidate; the prompt leaves them out, and this catches the ones it lists anyway.
const SOFT_SKILL =
  /team(?:f(?:ae|ä)hig|geist|player|work|spieler)|kommunikations(?:f(?:ae|ä)hig|st(?:ae|ä)rk)|communication skills|eigeninitiative|eigenverantwort|selbstst(?:ae|ä)ndig|zuverl(?:ae|ä)ssig|belastbar|flexibilit|lernbereit|motivation|engagement|auftreten|analytisch|strukturiert|organisationstalent|hands-on|problem-?solving|teamwork|reliab|proactiv|initiative|empath|kundenorientier|sorgf(?:ae|ä)ltig|verantwortungsbewusst|interesse an|interest in|leidenschaft|passion/i;
const LANGUAGE_WORD = /deutsch|englisch|german|english|sprach|language/i;

function isSoftSkill(text: string): boolean {
  return SOFT_SKILL.test(text) && !LANGUAGE_WORD.test(text);
}

/**
 * Clean up the model's checklist: drop entries without a valid status and
 * entries that are really an experience-years requirement, collapse
 * duplicates, and keep the first MAX_REQUIREMENTS in posting order.
 */
export function normalizeRequirements(raw: unknown): Requirement[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const requirements: Requirement[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const text = textOrNull(entry.text)?.replace(/\s+/g, " ");
    const status = pick<RequirementStatus>(entry.status, REQUIREMENT_STATUSES);
    if (!text || !status || YEARS_REQUIREMENT.test(text)) continue;
    const kind = pick<RequirementKind>(entry.kind, REQUIREMENT_KINDS) ?? "skill";
    if (kind !== "language" && isSoftSkill(text)) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    requirements.push({
      text:
        text.length > MAX_REQUIREMENT_CHARS ? `${text.slice(0, MAX_REQUIREMENT_CHARS - 1)}…` : text,
      kind,
      status,
      evidence: textOrNull(entry.evidence)?.slice(0, 120) ?? null,
      // The model sometimes calls nearly everything core; only the first few count.
      core: entry.core === true && requirements.filter((r) => r.core).length < MAX_CORE,
      // Older answers have no flag; they get the strict check.
      specific: entry.specific !== false,
    });
    if (requirements.length === MAX_REQUIREMENTS) break;
  }
  return requirements;
}

// ---- checking the model's claims ------------------------------------------------

/** Lower-case words only, so "Next.js", "next js" and "NEXT.JS" compare equal. */
export function normalizeEvidence(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9+#]+/g, " ")
    .trim();
}

// Filler words a quote may carry that prove nothing on their own.
const EVIDENCE_FILLER = new Set([
  "und",
  "and",
  "the",
  "der",
  "die",
  "das",
  "mit",
  "with",
  "von",
  "for",
  "fuer",
]);

/** Whether a requirement and its quote name the same thing ("Python-Kenntnisse" ↔ "Python"). */
export function sharesWord(requirement: string, evidence: string): boolean {
  const words = (text: string) =>
    normalizeEvidence(text)
      .split(" ")
      .filter((w) => w.length >= 2 && !EVIDENCE_FILLER.has(w));
  const asked = words(requirement);
  return words(evidence).some((e) =>
    asked.some(
      (a) => a === e || (e.length >= 3 && a.includes(e)) || (a.length >= 3 && e.includes(a)),
    ),
  );
}

/** Whether a quote really appears in the profile — as a phrase, or every word of it. */
export function evidenceIn(profile: string, evidence: string): boolean {
  const quote = normalizeEvidence(evidence);
  if (quote.length < 2) return false;
  const haystack = ` ${profile} `;
  if (haystack.includes(` ${quote} `)) return true;
  const words = quote.split(" ").filter((w) => w.length >= 3 && !EVIDENCE_FILLER.has(w));
  return words.length > 0 && words.every((w) => haystack.includes(` ${w} `));
}

/**
 * The model claims a requirement is met; the code checks the profile words it
 * quotes as proof. A small model marks Kubernetes or Power BI as "met" for a
 * React developer often enough to put the wrong jobs on top — so for a named
 * tool, a claim without a real quote counts as missing, a quote from the
 * basics list only as partly met, and a quote naming a different tool as
 * partly met.
 *
 * A general requirement ("Software engineering", "Kundenberatung") is judged
 * against the whole profile, often across languages, so no shared word is
 * needed: a quote from the strong list keeps the model's status, one from the
 * basics is partly met, and one that isn't in the profile at all is still
 * partly met rather than missing.
 */
// "Abgeschlossene kaufmännische Ausbildung", "Hochschulabschluss": a whole group
// of degrees, met by any degree in it ("Kauffrau für Büromanagement"), so no
// shared word is needed. "Studium der Informatik" names one and stays strict.
// The model marks these as specific even when the prompt says otherwise.
const DEGREE_GROUP = /(?:ausbildung|studium|abschluss|degree|apprenticeship)$/i;

function isDegreeGroup(text: string): boolean {
  return DEGREE_GROUP.test(text.trim());
}

export function verifyRequirements(
  requirements: Requirement[],
  candidate: Candidate,
): Requirement[] {
  return requirements.map((requirement) => {
    if (requirement.kind === "language") {
      const status = languageStatus(requirement.text, candidate.languages);
      if (status !== null && status !== requirement.status) {
        return {
          ...requirement,
          status,
          evidence: status === "missing" ? null : requirement.evidence,
        };
      }
    }
    if (requirement.status === "missing") return requirement;
    // Nothing to check a language against when the profile names none.
    if (requirement.kind === "language" && !candidate.languagesStated) return requirement;
    const specific = requirement.specific !== false && !isDegreeGroup(requirement.text);
    const evidence = requirement.evidence ?? "";
    if (evidence && evidenceIn(candidate.profile.strong, evidence)) {
      // "Azure: met — Google Cloud" is a neighbouring tool, not the thing asked
      // for. Fully met needs the quote to name it; languages translate freely.
      const named =
        !specific || requirement.kind === "language" || sharesWord(requirement.text, evidence);
      return requirement.status === "met" && !named
        ? { ...requirement, status: "partial" }
        : requirement;
    }
    if (evidence && evidenceIn(candidate.profile.basic, evidence)) {
      return { ...requirement, status: "partial" };
    }
    if (!specific) return { ...requirement, status: "partial", evidence: null };
    return { ...requirement, status: "missing", evidence: null };
  });
}

// ---- spoken languages -----------------------------------------------------------
// Checked in code: the model has confused "German C1" with the candidate's
// "Englisch B1" before. A requirement or a profile entry it can't parse is
// left to the model.

const LANGUAGES: Record<string, string> = {
  deutsch: "de",
  german: "de",
  englisch: "en",
  english: "en",
  franzoesisch: "fr",
  french: "fr",
  spanisch: "es",
  spanish: "es",
  italienisch: "it",
  italian: "it",
  polnisch: "pl",
  polish: "pl",
  niederlaendisch: "nl",
  dutch: "nl",
  tuerkisch: "tr",
  turkish: "tr",
  russisch: "ru",
  russian: "ru",
  portugiesisch: "pt",
  portuguese: "pt",
  arabisch: "ar",
  arabic: "ar",
  ukrainisch: "uk",
  ukrainian: "uk",
  chinesisch: "zh",
  chinese: "zh",
  mandarin: "zh",
  japanisch: "ja",
  japanese: "ja",
  schwedisch: "sv",
  swedish: "sv",
  daenisch: "da",
  danish: "da",
  tschechisch: "cs",
  czech: "cs",
  rumaenisch: "ro",
  romanian: "ro",
  ungarisch: "hu",
  hungarian: "hu",
  griechisch: "el",
  greek: "el",
  kroatisch: "hr",
  croatian: "hr",
};

// CEFR levels as numbers; native speakers above C2.
const CEFR: Record<string, number> = { a1: 1, a2: 2, b1: 3, b2: 4, c1: 5, c2: 6 };
const LEVEL_WORDS: Array<[RegExp, number]> = [
  [/muttersprach|native|erstsprache|mother tongue/, 7],
  [
    /verhandlungssicher|fliessend|fluent|business|exzellent|excellent|sehr gut|very good|proficient/,
    5,
  ],
  [/\bgut\b|good|solide|solid/, 4],
  [/grundkenntnisse|basic|elementar|grundlegend/, 2],
];

function languageLevel(text: string): number | null {
  const norm = normalizeEvidence(text);
  let best: number | null = null;
  for (const word of norm.split(" ")) if (CEFR[word]) best = Math.max(best ?? 0, CEFR[word]);
  for (const [pattern, level] of LEVEL_WORDS) {
    if (pattern.test(norm)) best = Math.max(best ?? 0, level);
  }
  return best;
}

function languageOf(text: string): string | null {
  for (const word of normalizeEvidence(text).split(" ")) {
    const stem = word.replace(/(?:kenntnisse|sprache)$/, "");
    if (LANGUAGES[stem]) return LANGUAGES[stem];
  }
  return null;
}

/** The candidate's languages, each with the highest level they state for it. */
export function spokenLanguages(text: string | null | undefined): Map<string, number | null> {
  const spoken = new Map<string, number | null>();
  for (const part of (text ?? "").split(/[,;\n]+/)) {
    const language = languageOf(part);
    if (!language) continue;
    const level = languageLevel(part);
    const known = spoken.get(language);
    spoken.set(language, known == null ? level : Math.max(known, level ?? 0));
  }
  return spoken;
}

/**
 * A language requirement against the profile: met at or above the level
 * asked, partial one level below, missing further below or not spoken at
 * all. null when the requirement or the profile's entry can't be read.
 */
export function languageStatus(
  requirement: string,
  spoken: Map<string, number | null>,
): RequirementStatus | null {
  const language = languageOf(requirement);
  if (!language || spoken.size === 0) return null;
  if (!spoken.has(language)) return "missing";
  const have = spoken.get(language) ?? null;
  // "Deutsch" without a level asks for good German.
  const asked = languageLevel(requirement) ?? 4;
  if (have === null) return null;
  if (have >= asked) return "met";
  return have === asked - 1 ? "partial" : "missing";
}

// What a posting has to say before "remote" is believed. The candidate wants
// to work from home as much as possible, so an unclear posting counts in their
// favour: a general "Homeoffice möglich" or "mobiles Arbeiten" is remote as
// long as the posting names no fixed office presence.
const REMOTE_EVIDENCE =
  /\bremote\b|home[\s-]?office|mobile[sn]?\s+(?:arbeiten|office|working)|ortsunabh(?:ae|ä)ngig|telearbeit|work(?:ing)? from (?:home|anywhere)/i;

// Fixed office presence: office days, a share of the week, "regelmäßig vor
// Ort", "Office-first". Any of these makes it hybrid, not remote.
// Only a working week's worth of days, so "30 Tage Urlaub, Homeoffice" never counts.
const NUMBER_WORD = String.raw`(?:[1-5](?:\s*(?:-|–|bis|or|to)\s*[1-5])?|ein(?:e[mn]?)?|zwei|drei|vier|f(?:ü|ue)nf|one|two|three|four)`;
const OFFICE_PRESENCE = new RegExp(
  [
    // "3 Tage im Büro", "2 Tage Homeoffice", "1-2 Tage pro Woche ins Büro", "3 days in the office"
    String.raw`(?<![\d,.])\b${NUMBER_WORD}\s*(?:tage?n?|days?)\b(?!\s*\w*urlaub)[^.,;\n]{0,40}?(?:b(?:ü|ue)ro|office|vor ort|pr(?:ä|ae)senz|home[\s-]?office|mobil|remote|on[\s-]?site|standort)`,
    // "Homeoffice an 2 Tagen pro Woche", "remote on 3 days a week"
    String.raw`(?:home[\s-]?office|mobil\w*|remote)[^.,;\n]{0,20}?(?<![\d,.])\b${NUMBER_WORD}\s*(?:tage?n?|days?)\b(?!\s*\w*urlaub)`,
    // "bis zu 50 % mobiles Arbeiten", "60% Home-Office" — anything short of 100 %
    String.raw`(?<!\d)(?:[1-9]?\d)\s?%[^.,;\n]{0,30}?(?:home|mobil|remote|b(?:ü|ue)ro|office|pr(?:ä|ae)senz|vor ort)`,
    // "Homeoffice-Anteil von 40 %"
    String.raw`(?:home[\s-]?office|mobil\w*|remote)[^.,;\n]{0,30}?(?<!\d)(?:[1-9]?\d)\s?%`,
    String.raw`regelm(?:ä|ae)(?:ss|ß)ig\w*\s+(?:vor ort|im b(?:ü|ue)ro|in the office|on[\s-]?site)`,
    String.raw`office[\s-]?first|mostly on[\s-]?site|b(?:ü|ue)rotage|pr(?:ä|ae)senztage|office days`,
    String.raw`rein\w*\s+remote[\s-]?t(?:ä|ae)tigkeit\w*\s+(?:ist\s+)?nicht|nicht\s+(?:rein|vollst(?:ä|ae)ndig|komplett|100\s?%)\s+remote`,
    String.raw`hybride?[snr]?\s+(?:arbeit|work|modell|model)`,
  ].join("|"),
  "i",
);

// Home office ruled out: on-site.
const NO_REMOTE = new RegExp(
  [
    String.raw`(?:remote|home[\s-]?office|mobile?s?\s+arbeiten|mobile office)[\w-]*[^.\n]{0,40}?\bnicht\s+(?:m(?:ö|oe)glich|vorgesehen|angeboten)`,
    String.raw`\bkein(?:e|en)?\s+(?:remote|home[\s-]?office|mobile?s?\s+arbeiten)`,
    String.raw`on[\s-]?site (?:position|role|only|job)|not (?:a )?remote|no remote|ausschlie(?:ss|ß)lich vor ort|100\s?%\s+vor ort`,
  ].join("|"),
  "i",
);

// Office presence without a number: "Hybrid", "vor Ort", "on-site", "Präsenz".
const OFFICE_HINT = /\bhybrid|vor[\s-]ort|on[\s-]?site|pr(?:ä|ae)senz/i;

/** Whether a posting names fixed office days or a share of office time anywhere. */
export function namesOfficePresence(text: string): boolean {
  return OFFICE_PRESENCE.test(text);
}

/**
 * Whether a few words of a posting say only that home office is possible —
 * "Homeoffice möglich", "mobiles Arbeiten" — naming no office days, no
 * office presence and not ruling it out.
 */
export function onlyHomeOfficePossible(text: string): boolean {
  return (
    REMOTE_EVIDENCE.test(text) &&
    !OFFICE_PRESENCE.test(text) &&
    !NO_REMOTE.test(text) &&
    !OFFICE_HINT.test(text)
  );
}

// ---- the candidate ------------------------------------------------------------

export type CandidatePreferences = Pick<
  Preferences,
  | "remote_ok"
  | "hybrid_ok"
  | "onsite_ok"
  | "excluded_employment_types"
  | "work_time_models"
  | "experience_years"
  | "level"
  | "dealbreakers"
  | "own_skills"
  | "basic_skills"
  | "spoken_languages"
> &
  Partial<
    Pick<
      Preferences,
      "lacking_skills" | "highest_degree" | "relevant_experience_years" | "remote_country"
    >
  >;

/** Whether hybrid or on-site work is fine at all — the commute cities only count then. */
export function isOfficeOk(prefs: Pick<Preferences, "hybrid_ok" | "onsite_ok">): boolean {
  return prefs.hybrid_ok !== false || prefs.onsite_ok !== false;
}

/** The preferences, reduced to what the rules compare against. */
export interface Candidate {
  remoteOk: boolean;
  hybridOk: boolean;
  onsiteOk: boolean;
  /** ISO code of the country they live in; null = remote jobs aren't checked by country. */
  remoteCountry: string | null;
  /** Their highest degree; null = not stated, degrees aren't checked. */
  degree: Degree | null;
  /** Normalised skills they say they don't have: a must-have naming one rules the job out. */
  lackingSkills: string[];
  excludedContracts: ExcludableContract[];
  /** vollzeit | teilzeit | minijob; empty = every working time is fine. */
  workTimes: string[];
  experienceYears: number | null;
  /** Years in the kind of work they're looking for; null = same as experienceYears. */
  relevantYears: number | null;
  /** The level they picked; jobs above it are held back. */
  level: PostingLevel;
  hasDealbreakers: boolean;
  /** Their dealbreakers as separate items, judged one by one. */
  dealbreakerItems: string[];
  /** Cities they'd commute to; empty when office work isn't wanted or none were given. */
  homes: Home[];
  /** Normalised profile text a requirement's evidence must appear in. */
  profile: { strong: string; basic: string };
  languagesStated: boolean;
  /** Their languages and levels, for the language check. */
  languages: Map<string, number | null>;
}

export const DEGREES: Degree[] = ["none", "ausbildung", "bachelor", "master", "phd"];
const CANDIDATE_DEGREES: Degree[] = ["none", "ausbildung", "bachelor", "master"];
const DEGREE_LABEL: Record<Degree, string> = {
  none: "No degree",
  ausbildung: "Vocational training",
  bachelor: "Bachelor's degree",
  master: "Master's degree",
  phd: "PhD",
};

/**
 * The candidate's dealbreakers as separate items, so each is judged on its
 * own: asked about "Kundenakquise, Vertrieb" as one, the model saw it in a
 * developer job "built together with customers".
 */
export function dealbreakerItems(text: string | null | undefined): string[] {
  return (text ?? "")
    .split(/[,;\n]+|\.\s+/)
    .map((s) => s.trim().replace(/\.$/, ""))
    .filter(Boolean)
    .slice(0, 20);
}

function lackingSkillList(text: string | null | undefined): string[] {
  return (text ?? "")
    .split(/[,;\n]+/)
    .map(normalizeEvidence)
    .filter((s) => s.length > 0);
}

/** Whether `phrase` appears in `text` as whole words ("go" in "go backend", not in "google"). */
function containsPhrase(text: string, phrase: string): boolean {
  return ` ${normalizeEvidence(text)} `.includes(` ${phrase} `);
}

/** The lacking skill an option names, if any. */
function lackingIn(option: string, lacking: string[]): string | null {
  return lacking.find((skill) => containsPhrase(option, skill)) ?? null;
}

/**
 * A must-have every option of which is on the candidate's "don't have" list:
 * "Kubernetes" blocks, "Java or Kotlin" only when both are listed.
 */
export function lackingMustHave(mustHave: MustHave, lacking: string[]): string | null {
  if (lacking.length === 0 || mustHave.kind === "language" || mustHave.anyOf.length === 0) {
    return null;
  }
  const hits = mustHave.anyOf.map((option) => lackingIn(option, lacking));
  return hits.every(Boolean) ? mustHave.anyOf.join(" or ") : null;
}

/** A checked requirement naming only skills the candidate says they lack is missing, whatever the model said. */
export function applyLackingSkills(requirements: Requirement[], lacking: string[]): Requirement[] {
  if (lacking.length === 0) return requirements;
  return requirements.map((r) => {
    if (r.kind === "language") return r;
    const options = r.text.split(/\s+(?:or|oder)\s+|\s*\/\s*/i);
    return options.every((o) => lackingIn(o, lacking))
      ? { ...r, status: "missing", evidence: null }
      : r;
  });
}

function yearsOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const years = Number(value);
  return Number.isFinite(years) && years >= 0 ? years : null;
}

/** `homes` are the candidate's cities, already resolved to points on the server. */
export function toCandidate(prefs: CandidatePreferences, homes: Home[] = []): Candidate {
  const officeOk = isOfficeOk(prefs);
  return {
    remoteOk: prefs.remote_ok !== false,
    hybridOk: prefs.hybrid_ok !== false,
    onsiteOk: prefs.onsite_ok !== false,
    remoteCountry: textOrNull(prefs.remote_country)?.toUpperCase() ?? null,
    degree: pick(prefs.highest_degree, CANDIDATE_DEGREES),
    lackingSkills: lackingSkillList(prefs.lacking_skills),
    excludedContracts: (prefs.excluded_employment_types ?? []).filter(
      (c): c is ExcludableContract => c in CONTRACT_IN_TITLE,
    ),
    workTimes: prefs.work_time_models ?? [],
    experienceYears: yearsOrNull(prefs.experience_years),
    relevantYears: yearsOrNull(prefs.relevant_experience_years),
    level: pick(prefs.level, LEVELS) ?? "mid",
    hasDealbreakers: Boolean(prefs.dealbreakers?.trim()),
    dealbreakerItems: dealbreakerItems(prefs.dealbreakers),
    homes: officeOk ? homes : [],
    profile: {
      // Dealbreakers are wishes, not abilities — never evidence.
      strong: normalizeEvidence(
        [prefs.own_skills, prefs.spoken_languages].filter(Boolean).join(" \n "),
      ),
      basic: normalizeEvidence(prefs.basic_skills ?? ""),
    },
    languagesStated: Boolean(prefs.spoken_languages?.trim()),
    languages: spokenLanguages(prefs.spoken_languages),
  };
}

// ---- the rules ----------------------------------------------------------------

const ARRANGEMENT_BLOCKED_LABEL: Record<WorkArrangement, string> = {
  remote: "Remote",
  hybrid: "Hybrid with office days",
  onsite: "On-site, no home office",
};

const CONTRACT_LABEL: Record<ExcludableContract, string> = {
  werkstudent: "Working student position",
  ausbildung: "Apprenticeship",
  studium: "Dual study programme",
  freelance: "Freelance contract",
  praktikum: "Internship",
};

// A contract form the title itself names. The model alone is not trusted to
// block on it: it has read "Erfahrung aus einem Werkstudentenjob" in the
// requirements as a working-student position before.
const CONTRACT_IN_TITLE: Record<ExcludableContract, RegExp> = {
  werkstudent: /werkstudent|working student/i,
  ausbildung: /ausbildung|azubi|auszubildende|apprentice/i,
  studium: /dual(?:es|er|e)?\s*stud|dual study/i,
  freelance: /freelanc|freiberuf|freie[rn]?\s+mitarbeit/i,
  praktikum: /praktik|\binterns?(?:hip)?\b/i,
};

const WORK_TIME_LABEL: Record<WorkTime, string> = {
  fulltime: "Full-time",
  parttime: "Part-time",
  both: "Full- or part-time",
  minijob: "Minijob",
};

// Which of the preferences page's working-time values a posting offers.
const WORK_TIME_OFFERS: Record<WorkTime, string[]> = {
  fulltime: ["vollzeit"],
  parttime: ["teilzeit"],
  both: ["vollzeit", "teilzeit"],
  minijob: ["minijob"],
};

const LEVEL_RANK: Record<PostingLevel, number> = { junior: 0, mid: 1, senior: 2 };
const LEVEL_LABEL: Record<PostingLevel, string> = {
  junior: "Junior",
  mid: "Mid-level",
  senior: "Senior",
};

// "(Senior)" or "Junior/Senior" in a title means the role is open to more than
// one level — that's for the model to judge from the requirements, not the title.
const SENIOR_TITLE = /\b(senior|sr\.|lead|principal|staff|head of)\b/i;

function isSeniorTitle(title: string): boolean {
  if (/junior|\(\s*senior\s*\)/i.test(title)) return false;
  return SENIOR_TITLE.test(title);
}

/** Below this many characters a posting says too little to prove a fit. */
export const MIN_DESCRIPTION_CHARS = 300;
/** Fewer concrete must-haves than this and "everything is met" means little. */
export const MIN_REQUIREMENTS_FOR_TOP = 3;

const years = (n: number) => `${n} year${n === 1 ? "" : "s"}`;
const cap = (tier: Chance) => (tier === "good" ? "at most Good" : "at most Fair");

/** Without the model's marks, the first requirements listed stand in for the core ones. */
const FALLBACK_CORE = 3;

/** The requirements the role is built around — marked by the model, else the first few. */
export function coreRequirements(requirements: Requirement[]): Requirement[] {
  const marked = requirements.filter((r) => r.core);
  return marked.length > 0 ? marked : requirements.slice(0, FALLBACK_CORE);
}

/** Share of the must-haves covered, a partial counting half. */
function coverage(requirements: Requirement[]): number {
  if (requirements.length === 0) return 1;
  const covered = requirements.reduce(
    (sum, r) => sum + (r.status === "met" ? 1 : r.status === "partial" ? 0.5 : 0),
    0,
  );
  return covered / requirements.length;
}

/**
 * The tier the checklist alone earns, before any rule pulls it down. Very good
 * needs every must-have met — a single gap, or one only partly met, is at most
 * Good. Below that the core requirements — what the role is built around —
 * weigh most, and the rest counts as a share.
 */
export function checklistChance(requirements: Requirement[]): Chance {
  const share = coverage(requirements);
  const core = coreRequirements(requirements);
  const coreMissing = core.filter((r) => r.status === "missing").length;
  if (
    requirements.length >= MIN_REQUIREMENTS_FOR_TOP &&
    requirements.every((r) => r.status === "met")
  ) {
    return "very_good";
  }
  // One key gap is fine for Good when nearly everything else fits.
  if ((coreMissing === 0 && share >= 0.55) || (coreMissing === 1 && share >= 0.75)) {
    return "good";
  }
  if ((coreMissing <= 1 && share >= 0.4) || share >= 0.6) return "fair";
  return "low";
}

export interface ChanceVerdict {
  chance: Chance;
  /** Hard rules this posting breaks — any one makes it Low. */
  blockers: string[];
  /** Every cap that applies, whether or not it decided the tier. */
  downgrades: string[];
  /** Distance from the nearest of the job's places to the closest home; null when not measured. */
  distanceKm: number | null;
  /** That nearest place. */
  workLocation: string | null;
}

/** The job place closest to any home, and whether some place is within some home's radius. */
function nearestHome(places: PlacePoints[], homes: Home[]) {
  let best = { km: Infinity, place: places[0].label };
  let within = false;
  for (const place of places) {
    for (const home of homes) {
      const km = closestKm(place.points, home.points);
      if (km <= home.radiusKm) within = true;
      if (km < best.km) best = { km, place: place.label };
    }
  }
  return { ...best, within };
}

// Reasons are joined with "; " — a place name must never carry one.
const asLabel = (text: string) => text.replace(/;/g, ",");

const ARRANGEMENT_ACCEPTED: Record<WorkArrangement, (c: Candidate) => boolean> = {
  remote: (c) => c.remoteOk,
  hybrid: (c) => c.hybridOk,
  onsite: (c) => c.onsiteOk,
};

const ARRANGEMENT_REFUSED: Record<WorkArrangement, string> = {
  remote: "you don't want fully remote jobs",
  hybrid: "you don't want hybrid jobs",
  onsite: "you don't want on-site jobs",
};

const radiiText = (homes: Home[]) =>
  homes.map((h) => `${h.radiusKm} km of ${asLabel(h.label)}`).join(" or ");

const DEGREE_RANK: Record<Degree, number> = {
  none: 0,
  ausbildung: 1,
  bachelor: 2,
  master: 3,
  phd: 4,
};

export interface BlockerCheck {
  /** Hard rules this posting breaks — any one makes it Low. */
  blockers: string[];
  /** Notes and caps from the same checks, in the downgrades' format. */
  downgrades: string[];
  /** The highest tier these checks still allow. */
  ceiling: Chance;
  distanceKm: number | null;
  workLocation: string | null;
}

/**
 * Step 2: everything that can rule a job out from the posting's facts alone,
 * before the model ever compares it with the profile. Deterministic: the same
 * facts and preferences always give the same answer.
 */
export function checkBlockers(facts: PostingFacts, candidate: Candidate): BlockerCheck {
  const blockers: string[] = [];
  const downgrades: string[] = [];
  let ceiling: Chance = "very_good";
  const limitTo = (tier: Chance, reason: string) => {
    ceiling = lowerChance(ceiling, tier);
    downgrades.push(`${reason} – ${cap(tier)}`);
  };

  // ---- where the work happens ----
  // The commute cities only ever count for office days: a remote job is never
  // measured, wherever the company sits.
  let distanceKm: number | null = null;
  let workLocation: string | null = null;
  const officeOk = candidate.hybridOk || candidate.onsiteOk;
  const measure = () => {
    if (candidate.homes.length === 0 || facts.places.length === 0) return null;
    // Measured from the edge of each city's area (all its postcodes), so
    // "Hamburg + 10 km" includes Norderstedt.
    const nearest = nearestHome(facts.places, candidate.homes);
    distanceKm = Math.round(nearest.km);
    workLocation = asLabel(nearest.place);
    return nearest;
  };

  if (facts.arrangement === "remote") {
    if (!candidate.remoteOk) {
      blockers.push(`${ARRANGEMENT_BLOCKED_LABEL.remote} – ${ARRANGEMENT_REFUSED.remote}`);
    }
    const countries = facts.remoteCountries ?? [];
    if (
      candidate.remoteCountry &&
      countries.length > 0 &&
      !countries.includes(candidate.remoteCountry)
    ) {
      blockers.push(
        `Remote only from ${countries.join("/")} – you live in ${candidate.remoteCountry}`,
      );
    }
    const residence = facts.residencePlaces ?? [];
    if (residence.length > 0 && candidate.homes.length > 0) {
      const nearest = nearestHome(residence, candidate.homes);
      if (!nearest.within) {
        blockers.push(
          `Must live in or near ${asLabel(nearest.place)} – you want within ${radiiText(candidate.homes)}`,
        );
      }
    }
    if (facts.remoteCertain === false) {
      // "Homeoffice möglich" may still mean office days. That only matters
      // when office days there wouldn't be fine.
      const nearest = measure();
      const officeWouldFail = !candidate.hybridOk || (nearest !== null && !nearest.within);
      if (officeWouldFail) {
        limitTo("good", "Remote not certain – the posting only says home office is possible");
      } else {
        downgrades.push("Remote not certain – the posting only says home office is possible");
      }
    }
  } else if (facts.arrangement !== null) {
    if (!ARRANGEMENT_ACCEPTED[facts.arrangement](candidate)) {
      blockers.push(
        `${ARRANGEMENT_BLOCKED_LABEL[facts.arrangement]} – ${ARRANGEMENT_REFUSED[facts.arrangement]}`,
      );
    } else if (candidate.homes.length > 0) {
      const nearest = measure();
      if (nearest === null) {
        // Not a cap: only a job that's provably too far is held back.
        downgrades.push("Location unknown – check the distance yourself");
      } else if (!nearest.within) {
        blockers.push(
          `Office in ${workLocation}, ${distanceKm} km away – you want within ${radiiText(candidate.homes)}`,
        );
      }
    }
  } else if (!officeOk) {
    blockers.push("Not clearly remote – the posting never says it's remote");
  } else if (candidate.homes.length > 0) {
    // The posting says nothing about the workplace: could be remote, could be
    // the office. Far away is a doubt, not proof.
    const nearest = measure();
    if (nearest === null) {
      downgrades.push("Location unknown – check the distance yourself");
    } else if (!nearest.within) {
      limitTo("fair", `Work model not stated, office in ${workLocation} is ${distanceKm} km away`);
    }
  }

  // ---- contract form ----
  // What the candidate doesn't accept is Low, whether the title or only the
  // text says so.
  for (const form of candidate.excludedContracts) {
    if (CONTRACT_IN_TITLE[form].test(facts.title) || facts.contractForm === form) {
      blockers.push(`${CONTRACT_LABEL[form]} – not a contract form you accept`);
    }
  }

  // ---- working time ----
  if (facts.workTime !== null && candidate.workTimes.length > 0) {
    const offered = WORK_TIME_OFFERS[facts.workTime];
    if (!offered.some((t) => candidate.workTimes.includes(t))) {
      blockers.push(`${WORK_TIME_LABEL[facts.workTime]} – not a working time you accept`);
    }
  }

  // ---- level ----
  // A senior role is Low unless the candidate's level is Senior.
  const senior = facts.level === "senior" || isSeniorTitle(facts.title);
  const seniorBlocked = senior && candidate.level !== "senior";
  if (seniorBlocked) {
    blockers.push(`Senior role – your level is ${LEVEL_LABEL[candidate.level]}`);
  }

  // ---- experience ----
  // Years the posting states always win over its level label, so the same gap
  // is never counted twice; a senior blocker already says it all. Compared with
  // the years in this kind of work when the candidate gave them.
  const required = facts.requiredYears;
  const have = candidate.relevantYears ?? candidate.experienceYears;
  if (!seniorBlocked) {
    if (required !== null && have !== null) {
      const gap = Math.ceil(required - have);
      const haveText = `you have ${years(have)}${candidate.relevantYears !== null ? " in this field" : ""}`;
      if (gap >= 3) blockers.push(`${years(required)} of experience required – ${haveText}`);
      else if (gap === 2) limitTo("fair", `Asks ${years(required)}, ${haveText}`);
      else if (gap === 1) limitTo("good", `Asks ${years(required)}, ${haveText}`);
    } else if (required === null && facts.level !== null && !senior) {
      // Only a level above theirs holds a job back; below it is fine.
      if (LEVEL_RANK[facts.level] > LEVEL_RANK[candidate.level]) {
        limitTo("fair", `${LEVEL_LABEL[facts.level]} role, above your level`);
      }
    }
  }

  // ---- degree ----
  // Only when the candidate stated theirs, and only a degree the posting makes
  // mandatory: "Studium oder vergleichbare Qualifikation" never blocks.
  const degree = facts.degreeRequired ?? null;
  if (
    candidate.degree !== null &&
    degree !== null &&
    !facts.degreeAlternative &&
    DEGREE_RANK[degree] > DEGREE_RANK[candidate.degree]
  ) {
    blockers.push(
      `${DEGREE_LABEL[degree]} required, no alternative – you have ${DEGREE_LABEL[candidate.degree].toLowerCase()}`,
    );
  }

  // ---- spoken languages ----
  // A language can't be learned on the job. Only what the code can read for
  // sure counts here; the rest is left to step 3.
  for (const mustHave of facts.mustHaves ?? []) {
    if (mustHave.kind !== "language") continue;
    const statuses = mustHave.anyOf.map((l) => languageStatus(l, candidate.languages));
    if (statuses.every((st) => st === "missing")) {
      blockers.push(`Missing language: ${mustHave.anyOf.join(" or ")}`);
    }
  }

  // ---- skills the candidate says they don't have ----
  // As a must-have it rules the job out; as a nice-to-have it doesn't matter.
  for (const mustHave of facts.mustHaves ?? []) {
    const lacking = lackingMustHave(mustHave, candidate.lackingSkills);
    if (lacking) blockers.push(`Requires ${lacking} – on your list of skills you don't have`);
  }

  return { blockers, downgrades, ceiling, distanceKm, workLocation };
}

/**
 * The tier for one posting: Low on any hard blocker, otherwise the lowest of
 * the model's proposal, the checklist's tier and every cap that applies.
 */
export function computeChance(facts: PostingFacts, candidate: Candidate): ChanceVerdict {
  const checked = checkBlockers(facts, candidate);
  const { blockers, downgrades } = checked;
  let ceiling = checked.ceiling;
  const limitTo = (tier: Chance, reason: string) => {
    ceiling = lowerChance(ceiling, tier);
    downgrades.push(`${reason} – ${cap(tier)}`);
  };

  // A spoken language can't be learned on the job.
  for (const requirement of facts.requirements) {
    if (requirement.status === "missing" && requirement.kind === "language") {
      blockers.push(`Missing language: ${requirement.text}`);
    }
  }

  // The model only names a dealbreaker; it counts only if the candidate wrote any.
  if (facts.dealbreaker && candidate.hasDealbreakers) {
    blockers.push(`Dealbreaker: ${facts.dealbreaker}`);
  }

  // Every must-have met, or it isn't Very good.
  const gaps = facts.requirements.filter((r) => r.status !== "met");
  if (gaps.length > 0) {
    limitTo(
      "good",
      `${gaps.length === 1 ? "A must-have is" : `${gaps.length} must-haves are`} not fully met`,
    );
  }

  // The work itself. Job titles don't matter, the tasks do: a posting can list
  // few requirements you happen to meet and still be a different line of work.
  if (facts.taskFit === "adjacent") {
    limitTo("good", "Tasks only partly match your experience");
  } else if (facts.taskFit === "different") {
    limitTo("fair", "Tasks differ from what you've done");
  }

  // A posting that says little can't prove a strong fit.
  if (facts.descriptionChars < MIN_DESCRIPTION_CHARS) {
    limitTo("fair", "Little or no job description");
  } else if (facts.requirements.length < MIN_REQUIREMENTS_FOR_TOP) {
    limitTo("good", "Posting names few concrete requirements");
  }

  let chance = lowerChance(checklistChance(facts.requirements), ceiling);
  // The model's own verdict can only lower the tier, never raise it.
  if (facts.proposedChance) chance = lowerChance(chance, facts.proposedChance);
  if (blockers.length > 0) chance = "low";
  return {
    chance,
    blockers,
    downgrades,
    distanceKm: checked.distanceKm,
    workLocation: checked.workLocation,
  };
}
