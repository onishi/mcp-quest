/**
 * Local phase 7-2 runner. The transport reads a fixture and never uses the network.
 * Usage: node --import tsx scripts/run-scenario-revision.ts TASK.json CONFIG.json RUN_DIR
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, relative, resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { z } from "zod";
import { generate } from "../apps/evolution/src/gateway.js";
import { BudgetLedger, worldDay } from "../apps/evolution/src/ledger.js";
import { revisionTaskSchema } from "./scenario-revision-task.js";

const positive = z.number().int().positive();
const limit = z.number().int().nonnegative();
const configSchema = z.object({
  limits: z.object({
    tokens: limit.optional(),
    calls: limit.optional(),
    costMicros: limit.optional(),
    timeMs: limit.max(2_147_483_647).optional(),
  }).strict().default({}),
  microsPerToken: positive,
  maxOutputTokens: positive,
  responseFile: z.string().min(1),
  usedTokens: positive,
  delayMs: z.number().int().nonnegative().max(2_147_483_647).default(0),
}).strict();
const checks = ["scope", "version", "compile", "reachability"];

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function save(path: string, data: unknown) {
  writeFileSync(path + ".tmp", JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  renameSync(path + ".tmp", path);
}

class Stop extends Error {}

async function run(taskFile: string, configFile: string, directory: string) {
  const started = performance.now();
  const task = revisionTaskSchema.parse(readJson(taskFile));
  const config = configSchema.parse(readJson(configFile));
  const { limits } = config;
  const source = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  directory = join(realpathSync(dirname(directory)), basename(directory));
  try {
    directory = realpathSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const fromSource = relative(realpathSync(source), directory);
  if (!fromSource || !fromSource.startsWith("../")) throw new Error("RUN_DIR must be outside the source checkout.");
  const repo = join(directory, "candidate.git");
  const checkpoint = join(directory, "resume.json");
  const lock = join(directory, "active");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  mkdirSync(lock);
  try {
    const db = new DatabaseSync(join(directory, "usage.sqlite"));
    try {
      db.exec("CREATE TABLE IF NOT EXISTS job (id INTEGER PRIMARY KEY CHECK (id = 1), metadata TEXT NOT NULL, response TEXT)");
      const stored = db.prepare("SELECT metadata, response FROM job WHERE id = 1").get() as
        { metadata: string; response: string | null } | undefined;
      const prior = stored ? JSON.parse(stored.metadata) as {
        task: typeof task; runId: string; microsPerToken: number;
      } : undefined;
      const runId = prior?.runId ?? `local:${worldDay(new Date())}:development`;
      const ledger = new BudgetLedger({
        all: <T>(query: string, ...params: (string | number | null)[]) => db.prepare(query).all(...params) as T[],
        run: (query, ...params) => { db.prepare(query).run(...params); },
      }, 0, undefined, 0, 0, 0, limits.tokens ?? 0, limits.calls ?? 0);
      ledger.init();

      const remaining = () => {
        const ms = (limits.timeMs ?? 0) - (performance.now() - started);
        if (ms < 1) throw new Stop("time_limit");
        return Math.floor(ms);
      };
      const execute = (program: string, args: string[], cwd: string, input?: string, overrides?: NodeJS.ProcessEnv) => {
        try {
          return execFileSync(program, args, {
            cwd, input, env: { ...process.env, ...overrides }, timeout: remaining(), killSignal: "SIGKILL", encoding: "utf8",
            stdio: ["pipe", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024,
          }).trim();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw new Stop("time_limit");
          throw error;
        }
      };
      const git = (...args: string[]) => execute("git", args, source);
      const isolated = (...args: string[]) => execute("git", ["--git-dir", repo, ...args], directory);
      const usage = () => {
        const { calls, tokens } = db.prepare(
          "SELECT COUNT(*) AS calls, COALESCE(SUM(COALESCE(used, reserved)), 0) AS tokens FROM llm_usage",
        ).get() as { calls: number; tokens: number };
        return { calls, tokens, costMicros: tokens * (prior?.microsPerToken ?? config.microsPerToken) };
      };

      let completed: string[] = [];
      let candidate: string | undefined;
      let failedCheck: string | undefined;
      let reason = "complete";
      let detail: string | undefined;
      try {
        if (!limits.tokens || !limits.calls || !limits.costMicros || !limits.timeMs) {
          throw new Stop("limits_unconfigured");
        }
        remaining();
        if (prior && (prior.task.taskId !== task.taskId || prior.task.path !== task.path ||
          prior.microsPerToken !== config.microsPerToken)) throw new Stop("approval_mismatch");
        const before = git("ls-tree", task.baseCommit, "--", task.path);
        if (!before.startsWith("100644 blob ")) throw new Stop("invalid_base_scenario");
        if (prior && (before !== git("ls-tree", prior.task.baseCommit, "--", task.path) ||
          before !== git("ls-tree", "HEAD", "--", task.path))) throw new Stop("base_changed");

        if (!stored) {
          db.prepare("INSERT INTO job (id, metadata) VALUES (1, ?)").run(
            JSON.stringify({ task, runId, microsPerToken: config.microsPerToken }),
          );
        }
        const original = git("show", `${task.baseCommit}:${task.path}`);
        let response = stored?.response;
        if (response == null) {
          const result = await generate(
            { apiKey: "fixture", model: "fixture", dailyTokenBudget: limits.tokens },
            {
              reserve: (...args) => {
                remaining();
                const spent = usage();
                if (spent.calls >= limits.calls!) throw new Stop("call_limit");
                const reservation = Math.max(args[3], config.usedTokens);
                if (reservation > Math.floor((limits.costMicros! - spent.costMicros) / config.microsPerToken)) {
                  throw new Stop("cost_limit");
                }
                return ledger.reserve(args[0], args[1], args[2], reservation);
              },
              settle: (runId, step, used, status, error) => ledger.settle(runId, step, used, status, error),
            },
            {
              runId, step: "scenario-revision", json: true, maxOutputTokens: config.maxOutputTokens,
              prompt: JSON.stringify({ task, instruction: "Return the complete revised scenario JSON.", original }),
            },
            async () => {
              const signal = AbortSignal.timeout(remaining());
              if (config.delayMs) await delay(config.delayMs, undefined, { signal });
              remaining();
              return Response.json({
                candidates: [{ content: { parts: [{ text: readFileSync(resolve(dirname(configFile), config.responseFile), "utf8") }] } }],
                usageMetadata: { totalTokenCount: config.usedTokens },
              });
            },
          );
          if (!result.ok) {
            remaining();
            throw new Stop(result.reason === "done" ? "response_unavailable" : result.reason);
          }
          response = result.text;
          db.prepare("UPDATE job SET response = ? WHERE id = 1").run(response);
        }
        const spent = usage();
        if (spent.tokens > limits.tokens) throw new Stop("budget");
        if (spent.calls > limits.calls) throw new Stop("call_limit");
        if (spent.costMicros > limits.costMicros) throw new Stop("cost_limit");
        remaining();

        // Build a private tree without checking out files or running candidate code.
        isolated("init", "--bare", repo);
        isolated("-c", "core.hooksPath=/dev/null", "fetch", "--no-tags", source, task.baseCommit);
        const blob = execute("git", ["--git-dir", repo, "hash-object", "-w", "--stdin"], directory, response);
        isolated("read-tree", task.baseCommit);
        isolated("update-index", "--cacheinfo", "100644", blob, task.path);
        const tree = isolated("write-tree");
        const date = isolated("show", "-s", "--format=%cI", task.baseCommit);
        const proposed = execute("git", [
          "--git-dir", repo, "-c", "user.name=Scenario Revision", "-c", "user.email=scenario-revision@localhost",
          "-c", "commit.gpgSign=false", "commit-tree", tree, "-p", task.baseCommit, "-m", "Propose scenario revision",
        ], directory, undefined, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
        const approved = join(directory, "approved-task.json");
        save(approved, task);
        let report: unknown;
        try {
          report = JSON.parse(execute(process.execPath, [
            "--import", validatorLoader, validator, approved, proposed,
          ], repo, undefined, { SCENARIO_REVISION_STATUS_JSON: "1" }));
        } catch (error) {
          if (error instanceof Stop) throw error;
          const stderr = (error as { stderr?: string }).stderr;
          let result: { error: string; checks: string[]; failed?: string } | undefined;
          try {
            if (stderr) result = JSON.parse(stderr.trim().split("\n").at(-1)!);
          } catch {
            detail = stderr?.trim();
          }
          if (result) {
            completed = result.checks;
            detail = result.error;
            failedCheck = result.failed;
          }
          throw new Stop("validation_failed");
        }
        completed = checks;
        remaining();
        isolated("update-ref", "refs/heads/candidate", proposed);
        save(join(directory, "candidate-report.json"), report);
        candidate = proposed;
      } catch (error) {
        reason = error instanceof Stop ? error.message : "execution_failed";
        detail ??= error instanceof Stop ? undefined : (error as Error).message;
      }
      const savedResponse = db.prepare("SELECT 1 FROM job WHERE response IS NOT NULL").get();
      const result = {
        taskId: task.taskId, baseCommit: task.baseCommit, path: task.path,
        candidateDiff: candidate ? { repository: "candidate.git", ref: "refs/heads/candidate", commit: candidate }
          : savedResponse
            ? { database: "usage.sqlite", field: "job.response" } : null,
        completed, failedCheck, unrun: checks.filter((check) => !completed.includes(check) && check !== failedCheck),
        usage: { ...usage(), elapsedMs: Math.ceil(performance.now() - started) },
        reason, detail,
        next: reason === "complete" ? "review_candidate"
          : reason === "base_changed" || reason === "validation_failed" || reason === "response_unavailable"
            ? "review_saved_work" : "review_limits_or_error_and_rerun",
      };
      save(checkpoint, result);
      process.stdout.write(JSON.stringify(result) + "\n");
      if (reason !== "complete") process.exitCode = 1;
    } finally {
      db.close();
    }
  } finally {
    rmSync(lock, { recursive: true });
  }
}

const validator = fileURLToPath(new URL("./check-scenario-revision.ts", import.meta.url));
const validatorLoader = import.meta.resolve("tsx");

try {
  const [task, config, directory, ...extra] = process.argv.slice(2);
  if (!task || !config || !directory || extra.length) throw new Error("Expected TASK.json CONFIG.json RUN_DIR.");
  await run(resolve(task), resolve(config), resolve(directory));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
