/**
 * Validate a committed candidate against an operator-approved task.
 * Usage: node --import tsx scripts/check-scenario-revision.ts TASK.json CANDIDATE_COMMIT [REPORT.json]
 */
import { execFileSync } from "node:child_process";
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compileWorld } from "@mcp-quest/kernel";
import { eldiaWorld } from "@mcp-quest/world";
import { z } from "zod";
import { factReachability } from "./fact-reachability.js";

const commitId = z.string().regex(/^[a-f0-9]{40}$/);
const taskSchema = z.object({
  taskId: z.string().min(1),
  baseCommit: commitId,
  path: z.string().regex(/^world\/scenarios\/[a-z0-9_]+\.json$/),
  handoff: z.string(),
}).strict();
const identity = z.object({ id: z.string(), version: z.number().int().positive() });

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

try {
  const [taskFile, candidateArg, reportFile, ...extra] = process.argv.slice(2);
  if (!taskFile || !candidateArg || extra.length) throw new Error("Expected TASK.json and CANDIDATE_COMMIT, with an optional REPORT.json.");
  const task = taskSchema.parse(JSON.parse(readFileSync(taskFile, "utf8")));
  const candidate = commitId.parse(candidateArg);
  for (const commit of [task.baseCommit, candidate]) {
    if (git("cat-file", "-t", commit).trim() !== "commit") throw new Error("Expected a Git commit.");
  }
  git("merge-base", "--is-ancestor", task.baseCommit, candidate);
  const changes = git("diff", "--no-ext-diff", "--no-renames", "--name-status", "-z", task.baseCommit, candidate, "--");
  if (changes !== `M\0${task.path}\0`) throw new Error("Candidate must modify only the approved scenario.");
  for (const commit of [task.baseCommit, candidate]) {
    if (!git("ls-tree", commit, "--", task.path).startsWith("100644 blob ")) {
      throw new Error("Scenario must be a regular non-executable file.");
    }
  }

  const before: unknown = JSON.parse(git("show", `${task.baseCommit}:${task.path}`));
  const after: unknown = JSON.parse(git("show", `${candidate}:${task.path}`));
  const previous = identity.parse(before);
  const next = identity.parse(after);
  if (previous.id !== next.id || next.version <= previous.version) {
    throw new Error("Scenario ID must stay the same and its version must increase.");
  }

  const index = eldiaWorld.scenarios.findIndex((source) => isDeepStrictEqual(source, before));
  if (index < 0) throw new Error("Approved base scenario must match a registered source in the validator checkout.");
  const scenarios = [...eldiaWorld.scenarios];
  scenarios[index] = after;
  const world = { ...eldiaWorld, scenarios };
  const compiled = await compileWorld(world);
  const reach = factReachability(world, compiled.scenarios);
  if (reach.deadScenarios.length) throw new Error(`Unreachable scenarios: ${reach.deadScenarios.join(", ")}`);

  const report = JSON.stringify({
    ...task, candidate, scenario: next, checks: ["scope", "version", "compile", "reachability"],
    warnings: compiled.warnings,
  }, null, 2) + "\n";
  if (reportFile) {
    const destination = resolve(reportFile);
    const staging = mkdtempSync(join(dirname(destination), ".scenario-report-"));
    try {
      const stagedReport = join(staging, "report.json");
      writeFileSync(stagedReport, report, { mode: 0o600 });
      linkSync(stagedReport, destination);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  process.stdout.write(report);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
