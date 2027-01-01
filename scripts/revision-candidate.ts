/**
 * Re-check a saved development result before it is published (phase 7, 7-4).
 * Nothing in the result is trusted: the candidate is read from its bundle into a throwaway
 * repository, rebuilt on the current checkout, and validated again by the trusted 7-1 validator.
 * This module never touches the network and never sees a GitHub credential.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { z } from "zod";
import { commitId, revisionTaskSchema } from "./scenario-revision-task.js";

export type ApprovedTask = z.infer<typeof revisionTaskSchema>;

/** A stop with a stable code. The code is safe to log; detail never holds a credential. */
export class PublishStop extends Error {
  constructor(readonly code: string, readonly detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

const checkNames = ["scope", "version", "compile", "reachability"];

/** The parts of DevelopmentSandbox.artifacts() that publishing needs. */
export const developmentResultSchema = z.object({
  task: revisionTaskSchema,
  reason: z.string(),
  running: z.boolean(),
  runId: z.string().max(200).optional(),
  completed: z.array(z.string()),
  failed: z.string().nullish(),
  unrun: z.array(z.string()),
  validation: z.object({
    ok: z.literal(true),
    bundle: z.string().max(2_000_000),
    report: z.object({ candidate: commitId, checks: z.array(z.string()) }),
  }),
  usage: z.object({ calls: z.number(), tokens: z.number(), nanos: z.number(), elapsedMs: z.number() }).nullish(),
});

export interface VerifiedRevision {
  task: ApprovedTask;
  /** The commit the revision was checked against and will be based on. */
  base: string;
  baseTree: string;
  /** The sandbox's candidate commit, for reference in the pull request. */
  candidate: string;
  /** The tree of the base with only the approved scenario replaced. */
  tree: string;
  blob: string;
  content: string;
  scenario: { id: string; from: number; to: number };
  checks: string[];
  warnings: string[];
  committedAt: string;
  runId: string | null;
  usage: { calls: number; tokens: number; nanos: number; elapsedMs: number } | null;
}

const validator = fileURLToPath(new URL("./check-scenario-revision.ts", import.meta.url));

/** `repo` must be a clean checkout of the latest base branch: its world definition is what the candidate is compiled with. */
export function verifyRevision(repo: string, approvedInput: unknown, resultInput: unknown): VerifiedRevision {
  const approved = revisionTaskSchema.parse(approvedInput);
  const parsed = developmentResultSchema.safeParse(resultInput);
  if (!parsed.success) throw new PublishStop("unverified", "The result holds no validated candidate.");
  const result = parsed.data;
  if (result.reason !== "complete" || result.running || result.failed || result.unrun.length > 0 ||
      !checkNames.every((name) => result.completed.includes(name) && result.validation.report.checks.includes(name))) {
    throw new PublishStop("unverified", "The development run did not finish every check.");
  }
  // The handoff may be renewed, but the ID, base and target must be the ones a human approved.
  if (result.task.taskId !== approved.taskId || result.task.path !== approved.path || result.task.baseCommit !== approved.baseCommit) {
    throw new PublishStop("approval_mismatch", "The result belongs to another approval.");
  }
  const { path, baseCommit } = approved;
  const { candidate } = result.validation.report;

  const run = (cwd: string, args: string[], input?: string) => execFileSync("git", args, {
    cwd, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 16_000_000,
  });
  if (run(repo, ["status", "--porcelain", "--untracked-files=no"]).trim()) {
    throw new PublishStop("checkout_dirty", "Tracked files are modified.");
  }
  const base = run(repo, ["rev-parse", "HEAD"]).trim();

  const work = mkdtempSync(join(tmpdir(), "publish-revision-"));
  try {
    // Borrow the checkout's objects, so the bundle's own objects and refs never enter it.
    const store = join(work, "candidate.git");
    run(work, ["init", "-q", "--bare", store]);
    writeFileSync(join(store, "objects/info/alternates"),
      `${run(repo, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]).trim()}\n`);
    const git = (args: string[], input?: string) => run(store, args, input);
    const tryGit = (args: string[]) => {
      try {
        return git(args);
      } catch {
        return undefined;
      }
    };
    if (tryGit(["merge-base", "--is-ancestor", baseCommit, base]) === undefined) {
      throw new PublishStop("base_unavailable", "The approved base is not part of this checkout's history.");
    }
    const entry = (commit: string) => /^100644 blob ([a-f0-9]{40})\t/.exec(git(["ls-tree", commit, "--", path]))?.[1];
    const approvedBlob = entry(baseCommit);
    if (!approvedBlob || entry(base) !== approvedBlob) {
      throw new PublishStop("base_conflict", "The approved scenario has changed since the approved base.");
    }

    const bundle = join(work, "candidate.bundle");
    writeFileSync(bundle, Buffer.from(result.validation.bundle, "base64"));
    if (tryGit(["bundle", "list-heads", bundle])?.trim() !== `${candidate} refs/heads/candidate` ||
        tryGit(["-c", "fetch.fsckObjects=true", "fetch", "-q", "--no-tags", bundle, "refs/heads/candidate:refs/heads/candidate"]) === undefined) {
      throw new PublishStop("bundle_invalid", "The bundle does not hold the reported candidate.");
    }
    if (git(["rev-list", "--parents", "-n", "1", candidate]).trim() !== `${candidate} ${baseCommit}`) {
      throw new PublishStop("bundle_invalid", "The candidate is not one commit on the approved base.");
    }

    const taskFile = join(work, "task.json");
    const validate = (task: ApprovedTask, commit: string) => {
      writeFileSync(taskFile, JSON.stringify(task));
      const output = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), validator, taskFile, commit], {
        cwd: store, encoding: "utf8", env: { ...process.env, SCENARIO_REVISION_STATUS_JSON: "1" }, maxBuffer: 16_000_000,
      });
      if (output.error || output.signal) throw new PublishStop("validator_interrupted");
      if (output.status !== 0) {
        let failed: unknown;
        try {
          failed = JSON.parse(output.stderr).failed;
        } catch {
          failed = undefined;
        }
        throw new PublishStop("validation_failed", typeof failed === "string" ? failed : "before the first check");
      }
      return z.object({
        scenario: z.object({ id: z.string(), version: z.number() }), checks: z.array(z.string()), warnings: z.array(z.string()),
      }).parse(JSON.parse(output.stdout));
    };
    // The candidate as saved: this is where a change outside the approved file is refused.
    validate(approved, candidate);

    const blob = entry(candidate)!;
    git(["read-tree", base]);
    git(["update-index", "--cacheinfo", `100644,${blob},${path}`]);
    const tree = git(["write-tree"]).trim();
    const rebuilt = git(["-c", "user.name=Scenario Revision", "-c", "user.email=scenario-revision@localhost",
      "-c", "commit.gpgSign=false", "commit-tree", tree, "-p", base, "-m", "Rebuild the candidate on the latest base"]).trim();
    const report = validate({ ...approved, baseCommit: base }, rebuilt);

    return {
      task: approved, base, candidate, tree, blob,
      baseTree: git(["rev-parse", `${base}^{tree}`]).trim(),
      content: git(["cat-file", "blob", blob]),
      scenario: { id: report.scenario.id, from: JSON.parse(git(["cat-file", "blob", approvedBlob])).version, to: report.scenario.version },
      checks: report.checks, warnings: report.warnings,
      committedAt: new Date(Number(git(["show", "-s", "--format=%ct", base]).trim()) * 1000).toISOString().replace(".000Z", "Z"),
      runId: result.runId ?? null,
      usage: result.usage ?? null,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
