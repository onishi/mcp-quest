import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeDevelopment, type DevelopmentRunner, type RevisionResponses, runDailyDevelopment,
} from "../../apps/evolution/src/development-daily.js";
import evolution, { scheduledWith } from "../../apps/evolution/src/development-entry.js";
import type { RevisionTask } from "../../apps/evolution/src/development-job.js";
import { developmentWorld } from "../helpers/development.js";

// Files is the only part of the Sandbox SDK the job uses; the fake container holds the files.
vi.mock("@cloudflare/sandbox", () => ({
  Files: class {
    constructor(private readonly container: { files: Map<string, string> }) {}
    async writeFile(path: string, content: string) {
      this.container.files.set(path, content);
    }
  },
}));

const baseA = "a".repeat(40);
const baseB = "b".repeat(40);
const original = JSON.stringify({ id: "fixture", version: 1 });
const good = { text: JSON.stringify({ id: "fixture", version: 2 }), inputTokens: 100, outputTokens: 200 };
const bad = { text: JSON.stringify({ id: "fixture", version: 1 }), inputTokens: 100, outputTokens: 200 };
const first: RevisionTask = { taskId: "revise-fixture", baseCommit: baseA, path: "world/scenarios/fixture.json", handoff: "approved" };
const second: RevisionTask = { ...first, taskId: "revise-other", path: "world/scenarios/other.json" };

/** 04:00 JST at the start of the given world day. */
const dawn = (day: string) => Date.parse(`${day}T19:00:00Z`) - 86_400_000;
const setDay = (day: string, minutes = 1) => vi.setSystemTime(dawn(day) + minutes * 60_000);

function setup(overrides?: Parameters<typeof developmentWorld>[0]) {
  const world = developmentWorld(overrides);
  world.bases.set(baseA, original);
  const go = (tasks: RevisionTask[], responses: RevisionResponses | undefined = () => [good, good], runner = world.runner) =>
    runDailyDevelopment({
      env: { ...world.env, DEVELOPMENT_DAILY: JSON.stringify({ worldId: "eldia", tasks }) }, runs: world.runs, runner, responses,
    });
  const calls = (day: string) => world.ledger.developmentUsage(day).calls;
  return { world, go, calls };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-10");
});
afterEach(() => {
  vi.useRealTimers();
});

describe("daily development runs (phase 7, 7-3)", () => {
  it("is off by default and claims nothing until tasks, limits and responses are all present", async () => {
    const { world, go } = setup();
    const base = { env: world.env, runs: world.runs, runner: world.runner, responses: () => [good] };
    expect(await runDailyDevelopment(base)).toEqual({ status: "disabled", reason: "not_configured" });
    for (const invalid of [
      "{", JSON.stringify({ worldId: "eldia", tasks: [first, first] }), JSON.stringify({ worldId: "a:b", tasks: [first] }),
      JSON.stringify({ worldId: "eldia", tasks: [{ ...first, path: "apps/game/src/app.ts" }] }),
      JSON.stringify({ worldId: "eldia", tasks: [{ ...first, taskId: "issue12-escort-herbs" }] }),
    ]) {
      expect(await runDailyDevelopment({ ...base, env: { ...world.env, DEVELOPMENT_DAILY: invalid } }))
        .toEqual({ status: "disabled", reason: "invalid_configuration" });
    }
    const unlimited = setup({ LLM_DEVELOPMENT_CALL_LIMIT: "0" });
    expect(await unlimited.go([first])).toEqual({ status: "disabled", reason: "limits" });
    expect(await runDailyDevelopment({
      ...base, responses: undefined, env: { ...world.env, DEVELOPMENT_DAILY: JSON.stringify({ worldId: "eldia", tasks: [first] }) },
    })).toEqual({ status: "disabled", reason: "no_responses" });
    expect(world.ledger.developmentRuns()).toEqual([]);
    expect(await go([])).toEqual({ status: "idle" });
  });

  it("runs once per world day, and a retry neither generates again nor spends more", async () => {
    const { world, go, calls } = setup();
    const result = await go([first]);
    expect(result).toMatchObject({
      status: "finished",
      run: {
        runId: "eldia:2027-01-10:development", status: "complete", resumedFrom: null,
        outcome: { reason: "complete", next: "review_candidate", savedResponses: 1, unrun: [], usage: { calls: 1, tokens: 300 } },
      },
    });
    const usage = world.ledger.developmentUsage("2027-01-10");
    setDay("2027-01-10", 300);
    expect(await go([first, second])).toMatchObject({ status: "recorded", run: { status: "complete" } });
    expect(world.box(first.taskId).container.starts).toBe(1);
    expect(world.ledger.developmentUsage("2027-01-10")).toEqual(usage);

    // A finished task never runs again; the next approved one starts on the next world day.
    setDay("2027-01-11");
    expect(await go([first, second])).toMatchObject({ status: "finished", run: { task: { taskId: second.taskId }, resumedFrom: null } });
    setDay("2027-01-12");
    expect(await go([first, second])).toEqual({ status: "idle" });
    expect(calls("2027-01-12")).toBe(0);
  });

  it("stops at the daily budget and continues the unfinished task first on the next world day", async () => {
    const { world, go, calls } = setup({ LLM_DEVELOPMENT_CALL_LIMIT: "1" });
    const stopped = await go([first], () => [bad, good]);
    expect(stopped).toMatchObject({
      status: "finished",
      run: {
        status: "stopped",
        outcome: {
          reason: "call_limit", next: "resume", candidate: null, savedResponses: 1,
          completed: ["scope"], failed: "version", unrun: ["compile", "reachability"], usage: { calls: 1, tokens: 300 },
        },
      },
    });
    expect(await go([first], () => [bad, good])).toMatchObject({ status: "recorded" });
    expect(calls("2027-01-10")).toBe(1);

    world.restart();
    setDay("2027-01-11");
    // The operator put a new task on top; yesterday's work still comes first, from its saved response.
    const resumed = await go([second, first], () => [{ ...bad, text: "must not be requested again" }, good]);
    expect(resumed).toMatchObject({
      status: "finished",
      run: { task: first, resumedFrom: "eldia:2027-01-10:development", outcome: { reason: "complete", savedResponses: 2, usage: { calls: 1 } } },
    });
    const saved = await world.box(first.taskId).instance.artifacts();
    expect(saved?.attempts).toEqual([bad.text, good.text]);
    setDay("2027-01-12");
    expect(await go([second, first])).toMatchObject({ status: "finished", run: { task: second } });
  });

  it("carries a task over several days without repeating a call or losing its ID", async () => {
    const { world, go, calls } = setup();
    world.hooks.before = (command) => {
      if (command === "validate") throw new Error("container stopped");
    };
    for (const [index, day] of ["2027-01-10", "2027-01-11", "2027-01-12"].entries()) {
      setDay(day);
      expect(await go([first, second])).toMatchObject({
        run: { task: { taskId: first.taskId }, status: "stopped", outcome: { reason: "container stopped", next: "resume", savedResponses: 1 } },
      });
      expect(calls(day)).toBe(index === 0 ? 1 : 0);
      world.restart();
    }
    world.hooks.before = undefined;
    setDay("2027-01-14"); // A skipped Cron day does not lose the task.
    expect(await go([first, second])).toMatchObject({
      run: { resumedFrom: "eldia:2027-01-12:development", status: "complete", outcome: { usage: { calls: 0, tokens: 0 } } },
    });
    expect(world.ledger.developmentRuns().map((run) => [run.worldDay, run.status])).toEqual([
      ["2027-01-14", "complete"], ["2027-01-12", "stopped"], ["2027-01-11", "stopped"], ["2027-01-10", "stopped"],
    ]);
  });

  it("recovers the saved response after the Worker and the Sandbox stop without reporting", async () => {
    const { world, go, calls } = setup();
    // The response is saved, then everything dies during validation and nothing reports back.
    let release!: () => void;
    const reached = new Promise<void>((resolve) => {
      world.hooks.before = (command) => {
        if (command !== "validate") return;
        resolve();
        return new Promise<void>((_, reject) => { release = () => reject(new Error("gone")); });
      };
    });
    const abandoned = go([first]);
    await reached;
    expect(await go([first])).toMatchObject({ status: "in_progress" });
    // Still running after the day changes: do not start a second copy.
    setDay("2027-01-11");
    expect(await go([first])).toMatchObject({ status: "in_progress", run: { worldDay: "2027-01-10" } });
    expect(world.ledger.developmentRuns()).toHaveLength(1);

    const dead = { storage: world.box(first.taskId).storage.sql.exec("SELECT data FROM revision_state").toArray() };
    expect(JSON.parse((dead.storage[0] as { data: string }).data)).toMatchObject({ reason: "pending", attempts: [good.text] });
    world.restart();
    world.hooks.before = undefined;
    expect(await go([first], () => [])).toMatchObject({
      status: "finished", run: { runId: "eldia:2027-01-11:development", resumedFrom: "eldia:2027-01-10:development", status: "complete" },
    });
    expect(world.ledger.developmentRuns()[1]).toMatchObject({
      status: "stopped", outcome: { reason: "interrupted", next: "resume", savedResponses: 1, usage: { calls: 1 } },
    });
    expect([calls("2027-01-10"), calls("2027-01-11")]).toEqual([1, 0]);
    release();
    await abandoned;
  });

  it("keeps a finished result when only its report was lost", async () => {
    const { world, go } = setup();
    const cutOff = (taskId: string): DevelopmentRunner => {
      const real = world.runner(taskId);
      return {
        busy: () => real.busy(), artifacts: () => real.artifacts(),
        run: async (...args) => {
          await real.run(...args);
          throw new Error("disconnected");
        },
      };
    };
    await expect(go([first, second], undefined, cutOff)).rejects.toThrow("disconnected");
    expect(await go([first, second])).toMatchObject({ status: "in_progress" });
    setDay("2027-01-11");
    expect(await go([first, second])).toMatchObject({ run: { task: second, status: "complete" } });
    expect(world.ledger.developmentRuns()[1]).toMatchObject({ status: "complete", outcome: { reason: "complete", savedResponses: 1 } });
    expect(world.box(first.taskId).container.starts).toBe(1);
  });

  it("never requests a response again once it was lost, and waits for a human", async () => {
    const { world, go, calls } = setup();
    expect(await go([first], () => [{ ...good, inputTokens: Number.NaN }])).toMatchObject({ run: { outcome: { reason: "error", savedResponses: 0 } } });
    const reserved = world.ledger.developmentUsage("2027-01-10");
    expect(reserved.tokens).toBeGreaterThan(40_000);
    setDay("2027-01-11");
    expect(await go([first])).toMatchObject({ run: { outcome: { reason: "done", next: "review_saved_work", usage: { calls: 0 } } } });
    for (const day of ["2027-01-12", "2027-01-13"]) {
      setDay(day);
      expect(await go([first, second])).toMatchObject({ status: "waiting", reason: "review" });
      expect(calls(day)).toBe(0);
    }
    expect(world.box(first.taskId).container.starts).toBe(2);
    // Withdrawing the approval lets the next task proceed and keeps the record.
    expect(await go([second])).toMatchObject({ status: "finished", run: { task: second } });
  });

  it("does not reserve anything when a fake response is missing", async () => {
    const { go, calls } = setup();
    expect(await go([first], () => undefined)).toMatchObject({ run: { outcome: { reason: "response_missing", next: "resume" } } });
    expect(calls("2027-01-10")).toBe(0);
    setDay("2027-01-11");
    expect(await go([first])).toMatchObject({ run: { status: "complete" } });
  });

  it("stops for a human after both attempts fail, until the approval changes", async () => {
    const { world, go, calls } = setup();
    expect(await go([first], () => [bad, bad])).toMatchObject({
      run: { outcome: { reason: "validation_failed", next: "review_saved_work", savedResponses: 2, usage: { calls: 2 } } },
    });
    setDay("2027-01-11");
    expect(await go([first])).toMatchObject({ status: "waiting", reason: "review" });
    expect(world.box(first.taskId).container.starts).toBe(1);
    expect(await go([{ ...first, handoff: "reviewed" }])).toMatchObject({ run: { outcome: { reason: "validation_failed" } } });
    expect(calls("2027-01-11")).toBe(0);
  });

  it("revalidates saved work on a new base only when the target scenario is unchanged", async () => {
    const { world, go, calls } = setup({ LLM_DEVELOPMENT_CALL_LIMIT: "1" });
    world.hooks.before = (command) => {
      if (command === "validate") throw new Error("container stopped");
    };
    await go([first]);
    world.hooks.before = undefined;

    setDay("2027-01-11");
    const renewed = { ...first, baseCommit: baseB };
    world.bases.set(baseB, JSON.stringify({ id: "fixture", version: 1, title: "changed on main" }));
    const conflict = await go([renewed, second]);
    expect(conflict).toMatchObject({
      run: { task: renewed, status: "stopped", outcome: { reason: "base_changed", next: "review_saved_work", savedResponses: 1, usage: { calls: 0 } } },
    });
    expect(await world.box(first.taskId).instance.artifacts()).toMatchObject({ task: first, attempts: [good.text] });
    setDay("2027-01-12");
    expect(await go([renewed, second])).toMatchObject({ status: "waiting", reason: "review" });

    const baseC = "c".repeat(40);
    world.bases.set(baseC, original);
    const result = await go([{ ...first, baseCommit: baseC }, second]);
    expect(result).toMatchObject({ run: { status: "complete", task: { baseCommit: baseC } } });
    expect(await world.box(first.taskId).instance.artifacts()).toMatchObject({ task: { baseCommit: baseC }, attempts: [good.text] });
    expect([calls("2027-01-10"), calls("2027-01-11"), calls("2027-01-12")]).toEqual([1, 0, 0]);
  });

  it("does not continue a task whose approved path changed", async () => {
    const { world, go } = setup();
    world.hooks.before = () => { throw new Error("container stopped"); };
    await go([first]);
    world.hooks.before = undefined;
    setDay("2027-01-11");
    expect(await go([{ ...first, path: second.path }, second])).toMatchObject({ status: "waiting", reason: "approval_mismatch" });
    expect(world.ledger.developmentRuns()).toHaveLength(1);
  });

  it("saves the work when the time budget runs out and resumes with the next day's budget", async () => {
    const { world, go, calls } = setup();
    world.hooks.before = (command) => {
      if (command === "validate") vi.setSystemTime(Date.now() + 600_000);
    };
    expect(await go([first], () => [bad, good])).toMatchObject({
      run: { outcome: { reason: "time_limit", next: "resume", savedResponses: 1, usage: { calls: 1, elapsedMs: 600_000 } } },
    });
    world.hooks.before = undefined;
    setDay("2027-01-11");
    expect(await go([first], () => [bad, good])).toMatchObject({ run: { status: "complete", outcome: { usage: { calls: 1 } } } });
    expect(calls("2027-01-10")).toBe(1);
  });

  it("logs identifiers and counts, never responses or command output", async () => {
    const { world, go } = setup();
    world.bases.delete(baseA);
    const line = describeDevelopment(await go([first]));
    expect(line).toContain("eldia:2027-01-10:development finished task=revise-fixture reason=read_base_failed next=resume");
    expect(line).not.toContain("unknown base");
  });

  it("runs after the world's daily jobs, stays off in the default entrypoint, and never fails with them", async () => {
    const { world } = setup();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const order: string[] = [];
      world.hooks.before = (command) => { order.push(command); };
      const pendingDays = vi.fn(async (): Promise<{ ok: boolean; result: string[] }> => {
        order.push("daily");
        return { ok: true, result: [] };
      });
      const env = {
        ...world.env, GAME: { pendingDays }, SANDBOX: { getByName: world.runner },
        DEVELOPMENT_DAILY: JSON.stringify({ worldId: "eldia", tasks: [first] }),
      };
      const trigger = async (scheduled: unknown, overrides = {}) => {
        const work: Promise<unknown>[] = [];
        const ctx = { waitUntil: (promise: Promise<unknown>) => void work.push(promise) };
        await (scheduled as (event: unknown, env: unknown, ctx: unknown) => Promise<void>)({}, { ...env, ...overrides }, ctx);
        return (await Promise.allSettled(work)).map((item) => item.status);
      };
      expect(await trigger(evolution.scheduled)).toEqual(["fulfilled", "fulfilled"]);
      expect(await trigger(scheduledWith(() => [good]), { DEVELOPMENT_DAILY: undefined })).toEqual(["fulfilled", "fulfilled"]);
      expect(world.ledger.developmentRuns()).toEqual([]);

      order.length = 0;
      expect(await trigger(scheduledWith(() => [good]))).toEqual(["fulfilled", "fulfilled"]);
      expect(order).toEqual(["daily", "egress", "source", "validate"]);

      // A broken world day neither starts nor stops the development step, and the reverse.
      setDay("2027-01-11");
      pendingDays.mockRejectedValueOnce(new Error("game unavailable"));
      const next = { DEVELOPMENT_DAILY: JSON.stringify({ worldId: "eldia", tasks: [second] }) };
      expect(await trigger(scheduledWith(() => [good]), next)).toEqual(["rejected", "fulfilled"]);
      expect(world.ledger.developmentRuns()[0]).toMatchObject({ worldDay: "2027-01-11", status: "complete" });
      setDay("2027-01-12");
      const broken = { DEVELOPMENT_DAILY: JSON.stringify({ worldId: "eldia", tasks: [{ ...first, taskId: "third" }] }) };
      const getByName = () => { throw new Error("no sandbox"); };
      expect(await trigger(scheduledWith(() => [good]), { ...broken, SANDBOX: { getByName } })).toEqual(["fulfilled", "fulfilled"]);
      expect(errors).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
      errors.mockRestore();
    }
  });
});
