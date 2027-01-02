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
    for (const [index, day] of ["2027-01-10", "2027-01-11"].entries()) {
      setDay(day);
      expect(await go([first, second])).toMatchObject({
        run: { task: { taskId: first.taskId }, status: "stopped", outcome: { reason: "container_stopped: container stopped", next: "resume", savedResponses: 1 } },
      });
      expect(calls(day)).toBe(index === 0 ? 1 : 0);
      world.restart();
    }
    world.hooks.before = undefined;
    setDay("2027-01-13"); // A skipped Cron day does not lose the task.
    expect(await go([first, second])).toMatchObject({
      run: { resumedFrom: "eldia:2027-01-11:development", status: "complete", outcome: { usage: { calls: 0, tokens: 0 } } },
    });
    expect(world.ledger.developmentRuns().map((run) => [run.worldDay, run.status])).toEqual([
      ["2027-01-13", "complete"], ["2027-01-11", "stopped"], ["2027-01-10", "stopped"],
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
    expect(await go([first], () => [{ ...good, inputTokens: Number.NaN }])).toMatchObject({
      run: { outcome: { reason: "error", next: "review_saved_work", savedResponses: 0 } },
    });
    const reserved = world.ledger.developmentUsage("2027-01-10");
    expect(reserved.tokens).toBeGreaterThan(40_000);
    for (const day of ["2027-01-11", "2027-01-12"]) {
      setDay(day);
      expect(await go([first, second])).toMatchObject({ status: "waiting", reason: "review" });
      expect(calls(day)).toBe(0);
    }
    expect(world.box(first.taskId).container.starts).toBe(1);
    // Even a renewed approval does not repeat the reserved call.
    setDay("2027-01-13");
    expect(await go([{ ...first, handoff: "again" }, second])).toMatchObject({
      run: { outcome: { reason: "done", next: "review_saved_work", usage: { calls: 0 } } },
    });
    setDay("2027-01-14");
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
      run: { task: renewed, status: "stopped", outcome: { reason: "base_changed", next: "review_base", savedResponses: 1, usage: { calls: 0 } } },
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

  it("stops for a human when the approved base is not in the image", async () => {
    const { world, go } = setup();
    world.bases.delete(baseA);
    expect(await go([first, second])).toMatchObject({
      run: { status: "stopped", outcome: { next: "review_base", savedResponses: 0, usage: { calls: 0 } } },
    });
    for (const day of ["2027-01-11", "2027-01-12"]) {
      setDay(day);
      expect(await go([first, second])).toMatchObject({ status: "waiting", reason: "review", run: { task: first } });
    }
    expect(world.box(first.taskId).container.starts).toBe(1);
    // Nothing was saved for the old base, so a renewed approval starts from the new content.
    world.bases.set(baseB, JSON.stringify({ id: "fixture", version: 1, title: "changed on main" }));
    expect(await go([{ ...first, baseCommit: baseB }, second])).toMatchObject({ run: { status: "complete" } });
  });

  it("does not hold a task without saved responses to its first base", async () => {
    const { world, go } = setup();
    expect(await go([first], () => [])).toMatchObject({ run: { outcome: { reason: "response_missing", savedResponses: 0 } } });
    world.bases.set(baseB, JSON.stringify({ id: "fixture", version: 1, title: "changed on main" }));
    setDay("2027-01-11");
    expect(await go([{ ...first, baseCommit: baseB }])).toMatchObject({ run: { status: "complete" } });
  });

  it("stops for a human after three runs without progress", async () => {
    // One reservation needs more than this whole daily budget, so no day can ever make the call.
    const { world, go, calls } = setup({ LLM_DEVELOPMENT_TOKEN_BUDGET: "30000" });
    for (const day of ["2027-01-10", "2027-01-11", "2027-01-12"]) {
      setDay(day);
      expect(await go([first, second])).toMatchObject({ run: { outcome: { reason: "budget", next: "resume" } } });
    }
    setDay("2027-01-13");
    expect(await go([first, second])).toMatchObject({ status: "waiting", reason: "no_progress" });
    expect(world.box(first.taskId).container.starts).toBe(3);
    expect(calls("2027-01-13")).toBe(0);
    expect(await go([{ ...first, handoff: "reviewed" }, second])).toMatchObject({ status: "finished" });
  });

  it("counts different stops as one stall, and a response beyond its reservation as lost", async () => {
    const { world, go } = setup();
    for (const [day, fails] of [["2027-01-10", true], ["2027-01-11", false], ["2027-01-12", true]] as const) {
      setDay(day);
      world.hooks.before = () => { if (fails) throw new Error("container stopped"); };
      expect(await go([first], () => [])).toMatchObject({ run: { outcome: { next: "resume", savedResponses: 0 } } });
    }
    setDay("2027-01-13");
    expect(await go([first], () => [])).toMatchObject({ status: "waiting", reason: "no_progress" });

    world.hooks.before = undefined;
    expect(await go([second], () => [{ ...good, outputTokens: 40_001 }])).toMatchObject({
      run: { outcome: { reason: "error", next: "review_saved_work", savedResponses: 0 } },
    });
  });

  it("keeps a saved response usable after an unexpected error", async () => {
    const { world, go, calls } = setup();
    const reserve = vi.spyOn(world.ledger, "reserveDevelopment");
    world.hooks.before = (command) => {
      if (command === "validate") reserve.mockImplementation(() => { throw new Error("Durable Object reset"); });
    };
    const result = await go([first], () => [bad, good]);
    expect(result).toMatchObject({ run: { outcome: { next: "review_saved_work", savedResponses: 1 } } });
    expect(describeDevelopment(result)).toContain("reason=unexpected_error ");
    reserve.mockRestore();
    world.hooks.before = undefined;
    setDay("2027-01-11");
    expect(await go([{ ...first, handoff: "reviewed" }], () => [bad, good])).toMatchObject({ run: { status: "complete" } });
    expect([calls("2027-01-10"), calls("2027-01-11")]).toEqual([1, 1]);
  });

  it("does not restart after outbound network access or a crashed validator", async () => {
    for (const failing of ["egress", "validate"] as const) {
      setDay("2027-01-10");
      const { world, go } = setup();
      world.hooks.exitCode = (command) => command === failing ? 1 : 0;
      const code = failing === "egress" ? "egress_probe_failed" : "validation_command_failed";
      const result = await go([first]);
      expect(result).toMatchObject({ run: { outcome: { next: "review_saved_work" } } });
      expect(describeDevelopment(result)).toContain(`reason=${code} `);
      setDay("2027-01-11");
      expect(await go([first])).toMatchObject({ status: "waiting", reason: "review" });
    }
  });

  it("adopts a candidate finished outside the daily run and settles a refused task", async () => {
    const { world, go, calls } = setup();
    await world.box(first.taskId).instance.run(first, [good]);
    await world.box(second.taskId).instance.run({ ...second, path: "world/scenarios/elsewhere.json" }, [good]);
    const spent = calls("2027-01-10");
    expect(await go([first, second])).toMatchObject({ run: { status: "complete", outcome: { reason: "complete", savedResponses: 1 } } });
    expect(calls("2027-01-10")).toBe(spent);
    setDay("2027-01-11");
    expect(await go([first, second])).toMatchObject({ run: { task: second, status: "stopped", outcome: { reason: "approval_changed", next: "review_saved_work" } } });
    setDay("2027-01-12");
    expect(await go([first, second])).toMatchObject({ status: "waiting", reason: "review" });
  });

  it("never reserves or reports another world day's budget when the day changes before the start", async () => {
    const { world, go } = setup();
    // The claim is made just before 04:00 JST and the Sandbox starts just after it.
    const lateRunner = (taskId: string): DevelopmentRunner => {
      const real = world.runner(taskId);
      return {
        busy: () => real.busy(), artifacts: () => real.artifacts(),
        run: async (...args) => {
          setDay("2027-01-11", 0);
          await world.box("another").instance.run({ ...second, taskId: "another" }, [good]);
          return real.run(...args);
        },
      };
    };
    setDay("2027-01-10", 24 * 60 - 1);
    const before = { calls: 1, tokens: 300 };
    const late = await go([first], undefined, lateRunner);
    expect(late).toMatchObject({
      run: { worldDay: "2027-01-10", status: "stopped", outcome: { reason: "time_limit", next: "resume", usage: { calls: 0, tokens: 0, nanos: 0, elapsedMs: 0 } } },
    });
    expect(world.box(first.taskId).container.starts).toBe(0);
    expect(world.ledger.developmentUsage("2027-01-11")).toMatchObject({ ...before, elapsedMs: 0 });
    expect(await go([first])).toMatchObject({ run: { worldDay: "2027-01-11", status: "complete", outcome: { usage: { calls: 2 } } } });
  });

  it("keeps the run's own day even if the ledger answers with a slot of another day", async () => {
    const { world, go } = setup();
    // The new day already has usage of its own, which must not appear in this run.
    setDay("2027-01-11");
    await world.box("another").instance.run({ ...second, taskId: "another" }, [good]);
    setDay("2027-01-10");
    const begin = world.ledger.beginDevelopment.bind(world.ledger);
    const other = vi.spyOn(world.ledger, "beginDevelopment").mockImplementation((lease, maximum) => {
      setDay("2027-01-11");
      return begin(lease, maximum);
    });
    expect(await go([first])).toMatchObject({
      run: { worldDay: "2027-01-10", outcome: { reason: "time_limit", next: "resume", usage: { calls: 0, elapsedMs: 0 } } },
    });
    expect(world.box(first.taskId).container.starts).toBe(0);
    other.mockRestore();
    // The unused reservation was returned to the new day.
    expect(world.ledger.developmentUsage("2027-01-11").elapsedMs).toBe(0);
    expect(await go([first])).toMatchObject({ run: { worldDay: "2027-01-11", status: "complete" } });
  });

  it("does not report a candidate of the old base as the result for a changed one", async () => {
    const { world, go } = setup();
    // The candidate passes every check, then the container cannot be confirmed as stopped.
    const { container } = world.box(first.taskId);
    const stop = vi.spyOn(container, "destroy").mockImplementation(async () => { throw new Error("still running"); });
    const kept = await go([first]);
    expect(kept).toMatchObject({
      run: { outcome: { reason: "cleanup_failed", next: "verify_container_stopped", completed: ["scope", "version", "compile", "reachability"], previousWork: null } },
    });
    const candidate = (kept as { run: { outcome: { candidate: string } } }).run.outcome.candidate;
    expect(candidate).toHaveLength(40);
    stop.mockRestore();
    container.running = false;

    setDay("2027-01-11");
    const renewed = { ...first, baseCommit: baseB };
    world.bases.set(baseB, JSON.stringify({ id: "fixture", version: 1, title: "changed on main" }));
    const conflict = await go([renewed]);
    expect(conflict).toMatchObject({
      run: {
        task: renewed, status: "stopped",
        outcome: {
          reason: "base_changed", next: "review_base", candidate: null, savedResponses: 1,
          completed: [], failed: null, unrun: ["scope", "version", "compile", "reachability"],
          previousWork: { baseCommit: baseA, candidate, completed: ["scope", "version", "compile", "reachability"], failed: null },
        },
      },
    });
    const line = describeDevelopment(conflict);
    expect(line).toContain(`checks=none previous_base=${baseA} previous_candidate=${candidate}`);
    expect(line).not.toContain(" candidate=");
    // The old candidate itself stays available.
    expect(await world.box(first.taskId).instance.artifacts()).toMatchObject({ task: first, validation: { ok: true, report: { candidate } } });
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

  it.each(["complete", "stopped"])("leaves no time limit behind once a %s run has ended", async (status) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    setDay("2027-01-10");
    const { world, go } = setup();
    if (status === "stopped") world.hooks.exitCode = (command) => command === "validate" ? 1 : 0;
    expect(await go([first])).toMatchObject({ run: { status } });
    const { container } = world.box(first.taskId);
    expect(container.signals).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
    // The container is gone: aborting its commands now would only raise "Network connection lost".
    await vi.advanceTimersByTimeAsync(600_000);
    expect(container.signals.every((signal) => !signal.aborted)).toBe(true);
  });

  it("aborts a command still running at the time limit and stops the container", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    setDay("2027-01-10");
    const { world, go } = setup();
    world.hooks.before = async (command) => {
      if (command === "validate") await vi.advanceTimersByTimeAsync(600_000);
    };
    expect(await go([first])).toMatchObject({ run: { outcome: { reason: "time_limit", next: "resume", savedResponses: 1 } } });
    const { container } = world.box(first.taskId);
    expect(container.signals.at(-1)!.aborted).toBe(true);
    expect(container.running).toBe(false);
  });

  it("logs identifiers and counts, never responses or command output", async () => {
    const { world, go } = setup();
    world.bases.delete(baseA);
    const line = describeDevelopment(await go([first]));
    expect(line).toContain("eldia:2027-01-10:development finished task=revise-fixture reason=read_base_failed next=review_base");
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
