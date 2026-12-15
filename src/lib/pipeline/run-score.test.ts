import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbJob, Preferences } from "@/lib/types";

// A fake database: records every score_runs update, and lets a test flip the
// run's status the way the Cancel route does.
const db = vi.hoisted(() => ({
  status: "running",
  runUpdates: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/supabase", () => {
  const result = { data: null, error: null };
  const builder = (table: string) => {
    let fields: Record<string, unknown> | null = null;
    const chain = {
      update(f: Record<string, unknown>) {
        fields = f;
        return chain;
      },
      upsert: async () => result,
      select: () => chain,
      eq: () => chain,
      single: async () => ({ data: { status: db.status }, error: null }),
      then(resolve: (r: typeof result) => unknown) {
        if (table === "score_runs" && fields) db.runUpdates.push(fields);
        return Promise.resolve(result).then(resolve);
      },
    };
    return chain;
  };
  return {
    CURRENT_USER_ID: "user_1",
    getSupabaseServerClient: () => ({ from: builder }),
    selectAll: async () => [],
  };
});

vi.mock("@/lib/geo/load", () => ({ getPlaceIndex: async () => ({}) }));

const scoreChunk = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/job-scorer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/job-scorer")>()),
  scoreChunk,
}));

const { runScorePipeline } = await import("./run-score");

const preferences = { remote_ok: true, hybrid_ok: false, onsite_ok: false } as Preferences;
const jobs = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `job-${i}` }) as DbJob);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A batch that scores every job after `ms`. */
const scoresAfter = (ms: number) => async (part: DbJob[]) => {
  await sleep(ms);
  return { results: part.map((j) => ({ job_id: j.id })), read: [], matches: [] };
};

/** A batch that never answers — until its signal fires. */
const hangs = (_part: DbJob[], _p: unknown, _g: unknown, options: { signal: AbortSignal }) =>
  new Promise((_, reject) =>
    options.signal.addEventListener("abort", () => reject(options.signal.reason)),
  );

const lastRunUpdate = () => db.runUpdates.at(-1)!;
const statusWrites = () => db.runUpdates.filter((u) => "status" in u).map((u) => u.status);

beforeEach(() => {
  db.status = "running";
  db.runUpdates = [];
  scoreChunk.mockReset();
});

describe("runScorePipeline", () => {
  it("keeps scoring the other batches while one hangs, and Cancel stops the hung one", async () => {
    scoreChunk.mockImplementationOnce(hangs).mockImplementation(scoresAfter(5));
    const run = runScorePipeline("run", jobs(50), preferences, { tickMs: 20 });

    await sleep(150);
    // The 9 other batches are done although the first one still hangs.
    expect(lastRunUpdate().scored).toBe(45);

    db.status = "cancelled";
    const started = Date.now();
    expect(await run).toEqual({ scored: 45, failed: 0 });
    expect(Date.now() - started).toBeLessThan(500);
    // The hung batch's request was aborted (its signal fired), not counted as
    // failed, and the run is not overwritten as completed.
    expect(scoreChunk.mock.calls[0][3].signal.aborted).toBe(true);
    expect(statusWrites()).not.toContain("completed");
  });

  it("ends itself at its time limit as completed with jobs left for the next part", async () => {
    scoreChunk.mockImplementation(scoresAfter(40));
    const result = await runScorePipeline("run", jobs(200), preferences, {
      stopAt: Date.now() + 100,
      tickMs: 20,
    });

    expect(result.scored).toBeGreaterThan(0);
    expect(result.scored).toBeLessThan(200);
    expect(result.failed).toBe(0);
    expect(lastRunUpdate()).toMatchObject({ status: "completed", scored: result.scored });
  });

  it("scores everything and completes when there is time", async () => {
    scoreChunk.mockImplementation(scoresAfter(1));
    expect(await runScorePipeline("run", jobs(23), preferences, { tickMs: 20 })).toEqual({
      scored: 23,
      failed: 0,
    });
    expect(lastRunUpdate()).toMatchObject({ status: "completed", completed_chunks: 5 });
  });

  it("counts a batch that keeps failing as failed and goes on", async () => {
    const scores = scoresAfter(1);
    scoreChunk.mockImplementation(async (part: DbJob[]) => {
      if (part[0].id === "job-0") throw new Error("boom");
      return scores(part);
    });
    expect(await runScorePipeline("run", jobs(10), preferences, { tickMs: 20 })).toEqual({
      scored: 5,
      failed: 5,
    });
    // Tried twice: once and one retry.
    expect(scoreChunk.mock.calls.filter(([part]) => part[0].id === "job-0")).toHaveLength(2);
  });
});
