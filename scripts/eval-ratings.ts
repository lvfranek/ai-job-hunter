// Compares the app's chance tiers with your own hand ratings.
//
//   npm run eval:ratings -- <path/to/ratings.json>            # scores stored in the database
//   npm run eval:ratings -- <path/to/ratings.json> --live     # score those jobs again now, write nothing
//   npm run eval:ratings -- <path/to/ratings.json> --live --limit 100
//
// The ratings file maps a jobs.id to your verdict:
//   { "<jobs.id>": { "urteil": "bewerben" | "vielleicht" | "nein", "grund": "..." } }
// It holds personal data: keep it OUTSIDE the repo and never commit it.
//
// --live runs the current scoring code (both AI steps and the rules) on the
// rated jobs with your saved preferences and prints the cost; nothing is saved.
// --prefs <file.json> (with --live) merges preference fields over the saved
//   ones, e.g. { "remote_country": "DE", "onsite_ok": false }, to try settings
//   before saving them. Keep that file outside the repo too.
// --show low|good|very_good also lists the jobs where tier and verdict disagree.

import { readFileSync } from "node:fs";
import path from "node:path";
import { CHANCES, chanceShortLabels, type Chance } from "@/lib/chance";
import { FIRST_PROFILE_ID } from "@/lib/job-profiles";
import type { Usage } from "@/lib/openrouter";
import { CURRENT_USER_ID, getSupabaseServerClient, selectAll } from "@/lib/supabase";
import type { DbJob, Preferences } from "@/lib/types";

const VERDICTS = ["bewerben", "vielleicht", "nein"] as const;
type Verdict = (typeof VERDICTS)[number];

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

// The first argument that is neither a flag nor a flag's value.
const WITH_VALUE = new Set(["--limit", "--show", "--prefs"]);
const file = process.argv
  .slice(2)
  .find((arg, i, all) => !arg.startsWith("--") && !WITH_VALUE.has(all[i - 1]));
const LIVE = process.argv.includes("--live");
const LIMIT = Number(flag("limit") ?? 0) || null;
const SHOW = flag("show") as Chance | undefined;
const PREFS_FILE = flag("prefs");

if (!file) {
  console.error(
    "Usage: npm run eval:ratings -- <ratings.json> [--live] [--prefs file.json] [--limit N] [--show tier]",
  );
  process.exit(1);
}

/** Personal files never live in the (public) repo. */
function outsideRepo(file: string, what: string): string {
  const resolved = path.resolve(file);
  if (resolved.startsWith(path.resolve(process.cwd()) + path.sep)) {
    console.error(`The ${what} holds personal data — keep it outside the repo.`);
    process.exit(1);
  }
  return resolved;
}
const resolved = outsideRepo(file, "ratings file");

type Ratings = Record<string, { urteil?: string; grund?: string }>;
const ratings = JSON.parse(readFileSync(resolved, "utf8")) as Ratings;

async function main() {
  const supabase = getSupabaseServerClient();
  const ids = Object.keys(ratings).filter((id) =>
    VERDICTS.includes(ratings[id]?.urteil as Verdict),
  );

  type Row = DbJob & { job_matches: { chance: Chance | null; blocker: string | null } | null };
  const rows: Row[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    rows.push(
      ...(await selectAll<Row>((from, to) =>
        supabase
          .from("jobs")
          .select("*, job_matches(chance, blocker)")
          .eq("user_id", CURRENT_USER_ID)
          .in("id", ids.slice(i, i + 200))
          .order("id")
          .range(from, to),
      )),
    );
  }

  const tiers = new Map<string, { chance: Chance; blocker: string | null }>();
  let jobs = rows;
  if (LIVE) {
    if (LIMIT) jobs = jobs.slice(0, LIMIT);
    const { data: prefs, error } = await supabase
      .from("preferences")
      .select("*")
      .eq("profile_id", FIRST_PROFILE_ID)
      .single();
    if (error) throw new Error(`Loading preferences failed: ${error.message}`);
    const preferences = {
      ...(prefs as Preferences),
      ...(PREFS_FILE
        ? (JSON.parse(
            readFileSync(outsideRepo(PREFS_FILE, "preferences file"), "utf8"),
          ) as Partial<Preferences>)
        : {}),
    };
    // Loaded here so a plain report needs neither the place data nor the AI client.
    const { scoreJobs } = await import("@/lib/ai/job-scorer");
    const { buildPlaceIndex, resolveHomes } = await import("@/lib/geo/places");
    const { default: placeData } = await import("@/lib/geo/places-dach.json");
    const { isOfficeOk } = await import("@/lib/scoring-rules");
    const index = buildPlaceIndex(placeData);
    const homes = isOfficeOk(preferences)
      ? resolveHomes(index, preferences.work_locations ?? []).homes
      : [];
    const usage = { calls: 0, prompt: 0, completion: 0, cost: 0 };
    const onUsage = (u: Usage) => {
      usage.calls += 1;
      usage.prompt += u.promptTokens;
      usage.completion += u.completionTokens;
      usage.cost += u.cost ?? 0;
    };
    const started = Date.now();
    const results = await scoreJobs(
      jobs,
      preferences,
      { index, homes },
      {
        onUsage,
        onProgress: (done, total) => process.stderr.write(`\r  scored ${done}/${total}`),
      },
    );
    process.stderr.write("\n");
    for (const r of results) tiers.set(r.job_id, { chance: r.chance, blocker: r.blocker });
    console.log(
      `Live run: ${results.length}/${jobs.length} jobs, ${usage.calls} AI calls, ` +
        `${usage.prompt} in / ${usage.completion} out tokens, $${usage.cost.toFixed(4)} ` +
        `($${(usage.cost / Math.max(1, results.length)).toFixed(5)} per job), ` +
        `${Math.round((Date.now() - started) / 1000)} s`,
    );
  } else {
    for (const row of rows) {
      if (row.job_matches?.chance) {
        tiers.set(row.id, { chance: row.job_matches.chance, blocker: row.job_matches.blocker });
      }
    }
  }

  // ---- report -------------------------------------------------------------------
  const matrix = new Map<Chance, Record<Verdict, number>>(
    CHANCES.map((c) => [c, { bewerben: 0, vielleicht: 0, nein: 0 }]),
  );
  let compared = 0;
  for (const job of jobs) {
    const tier = tiers.get(job.id);
    if (!tier) continue;
    matrix.get(tier.chance)![ratings[job.id].urteil as Verdict] += 1;
    compared += 1;
  }

  console.log(
    `\n${ids.length} rated jobs in the file, ${rows.length} still in the database, ` +
      `${compared} with a tier compared.\n`,
  );
  const pad = (s: string | number, n: number) => String(s).padStart(n);
  console.log(`${"".padEnd(10)}${VERDICTS.map((v) => pad(v, 12)).join("")}${pad("total", 8)}`);
  for (const chance of [...CHANCES].reverse()) {
    const row = matrix.get(chance)!;
    const total = VERDICTS.reduce((s, v) => s + row[v], 0);
    console.log(
      `${chanceShortLabels[chance].padEnd(10)}${VERDICTS.map((v) => pad(row[v], 12)).join("")}${pad(total, 8)}`,
    );
  }

  const share = (chance: Chance, verdicts: Verdict[]) => {
    const row = matrix.get(chance)!;
    const total = VERDICTS.reduce((s, v) => s + row[v], 0);
    const hits = verdicts.reduce((s, v) => s + row[v], 0);
    return total === 0 ? "–" : `${Math.round((hits / total) * 100)} % (${hits}/${total})`;
  };
  console.log(`\n"nein" among Very good:            ${share("very_good", ["nein"])}   goal ≤ 10 %`);
  console.log(`"nein" among Good:                 ${share("good", ["nein"])}   goal ≤ 25 %`);
  console.log(`"bewerben/vielleicht" among Low:   ${share("low", ["bewerben", "vielleicht"])}`);
  const positives = VERDICTS.slice(0, 2);
  const allPositive = CHANCES.reduce(
    (s, c) => s + positives.reduce((t, v) => t + matrix.get(c)![v], 0),
    0,
  );
  const topPositive = (["good", "very_good"] as Chance[]).reduce(
    (s, c) => s + positives.reduce((t, v) => t + matrix.get(c)![v], 0),
    0,
  );
  console.log(
    `"bewerben/vielleicht" rated Good+: ${allPositive ? Math.round((topPositive / allPositive) * 100) : 0} % (${topPositive}/${allPositive})`,
  );

  if (SHOW) {
    console.log(`\nDisagreements in ${SHOW}:`);
    for (const job of jobs) {
      const tier = tiers.get(job.id);
      const verdict = ratings[job.id].urteil as Verdict;
      if (tier?.chance !== SHOW) continue;
      const wrong = SHOW === "low" ? verdict !== "nein" : verdict === "nein";
      if (!wrong) continue;
      console.log(`- ${job.id} ${job.title} | ${verdict}: ${ratings[job.id].grund ?? ""}`);
      if (tier.blocker) console.log(`    blocker: ${tier.blocker}`);
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
