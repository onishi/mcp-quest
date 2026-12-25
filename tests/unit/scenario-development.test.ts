import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { expect, it } from "vitest";

const path = "world/scenarios/goblin_village.json";
const scenario = JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const revision = { ...scenario, title: "鉱山の見張り", version: scenario.version + 1 };
const script = fileURLToPath(new URL("../../scripts/run-scenario-revision.ts", import.meta.url));
const budget = { tokens: 100_000, calls: 1, costMicros: 100_000, timeMs: 8_000 };

function withRepository(test: (fixture: ReturnType<typeof fixtureFor>) => void) {
  const root = mkdtempSync(join(tmpdir(), "scenario-development-"));
  try {
    test(fixtureFor(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function fixtureFor(root: string) {
  const cwd = join(root, "source");
  const runDir = join(root, "run");
  const response = join(root, "response.json");
  const taskFile = join(root, "task.json");
  const configFile = join(root, "config.json");
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const save = (path: string, contents: unknown) => writeFileSync(path, JSON.stringify(contents));
  const commit = () => {
    git("add", "--", path);
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  mkdirSync(join(cwd, "world/scenarios"), { recursive: true });
  git("init", "-q", "-b", "original");
  save(join(cwd, path), scenario);
  const baseCommit = commit();
  save(response, revision);
  save(taskFile, { taskId: "test-7-2", baseCommit, path, handoff: "test" });
  save(join(cwd, "unsaved.txt"), "preserve");
  const run = (limits: Partial<typeof budget> = budget, delayMs = 0) => {
    save(configFile, { limits, microsPerToken: 1, maxOutputTokens: 4000, responseFile: "response.json", usedTokens: 100, delayMs });
    const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), script, taskFile, configFile, runDir], {
      cwd, encoding: "utf8", timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    const checkpoint = join(runDir, "resume.json");
    expect(existsSync(checkpoint), result.stderr).toBe(true);
    return { status: result.status, checkpoint: JSON.parse(readFileSync(checkpoint, "utf8")) };
  };
  const snapshot = () => ({
    status: git("status", "--porcelain"),
    refs: git("show-ref"),
    branch: git("branch", "--show-current"),
    unsaved: readFileSync(join(cwd, "unsaved.txt"), "utf8"),
    scenario: readFileSync(join(cwd, path), "utf8"),
  });
  return { cwd, runDir, response, git, run, save, commit, snapshot };
}

it("publishes a single validated scenario commit in isolation and replays the saved response", () => {
  withRepository(({ cwd, runDir, response, git, run, save, commit, snapshot }) => {
    const original = snapshot();
    const first = run();
    expect(first.checkpoint).toMatchObject({
      reason: "complete", usage: { calls: 1, tokens: 100, costMicros: 100 },
      completed: ["scope", "version", "compile", "reachability"], unrun: [],
    });
    expect(first.status).toBe(0);
    expect(snapshot()).toEqual(original);
    const report = JSON.parse(readFileSync(join(runDir, "candidate-report.json"), "utf8"));
    const candidateGit = (...args: string[]) => git("--git-dir", join(runDir, "candidate.git"), ...args);
    expect(candidateGit("rev-parse", "refs/heads/candidate")).toBe(report.candidate);
    expect(candidateGit("diff", "--name-only", report.baseCommit, report.candidate)).toBe(path);
    expect(JSON.parse(candidateGit("show", `${report.candidate}:${path}`))).toEqual(revision);

    rmSync(response);
    expect(run().checkpoint).toMatchObject({ reason: "complete", usage: { calls: 1 }, candidateDiff: { commit: report.candidate } });
    expect(snapshot()).toEqual(original);

    save(join(cwd, path), { ...scenario, title: "base update" });
    commit();
    const changed = snapshot();
    expect(run().checkpoint).toMatchObject({ reason: "base_changed", usage: { calls: 1 } });
    expect(snapshot()).toEqual(changed);
  });
}, 30_000);

it.each([
  [{ tokens: 1 }, "budget"],
  [{ calls: 0 }, "limits_unconfigured"],
  [{ costMicros: 1 }, "cost_limit"],
  [{ timeMs: 1 }, "time_limit"],
] as const)("stops and saves a checkpoint with limits %j", (override, reason) => {
  withRepository(({ run, snapshot }) => {
    const original = snapshot();
    expect(run({ ...budget, ...override })).toMatchObject({
      status: 1, checkpoint: { reason, candidateDiff: null, completed: [], usage: { calls: 0 } },
    });
    expect(snapshot()).toEqual(original);
    expect(run().checkpoint.reason).toBe("complete");
  });
});

it("stops at the call cap after a timed-out attempt and never repeats the reserved step", () => {
  withRepository(({ run, response }) => {
    const expired = run({ ...budget, timeMs: 2000 }, 5000);
    expect(expired.checkpoint).toMatchObject({ reason: "time_limit", usage: { calls: 1 } });
    rmSync(response);
    expect(run().checkpoint).toMatchObject({ reason: "call_limit", usage: { calls: 1 } });
    expect(run({ ...budget, calls: 2 }).checkpoint).toMatchObject({
      reason: "response_unavailable", usage: { calls: 1 },
    });
  });
});

it.each([
  [{ ...revision, version: scenario.version }, ["scope"]],
  [{ ...revision, nodes: [] }, ["scope", "version"]],
])("retains invalid revisions for diagnosis without publishing a candidate", (invalid, completed) => {
  withRepository(({ run, runDir, response, save, snapshot }) => {
    const original = snapshot();
    save(response, invalid);
    expect(run()).toMatchObject({
      status: 1, checkpoint: { reason: "validation_failed", completed, usage: { calls: 1 },
        candidateDiff: { database: "usage.sqlite", field: "job.response" } },
    });
    expect(existsSync(join(runDir, "candidate-report.json"))).toBe(false);
    expect(existsSync(join(runDir, "candidate.git/refs/heads/candidate"))).toBe(false);
    expect(snapshot()).toEqual(original);
  });
});
