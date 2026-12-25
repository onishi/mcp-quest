/** Fixed command inside the development image. Model output is only read as JSON data. */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { revisionTaskSchema } from "./scenario-revision-task.js";

const [taskFile, responseFile] = process.argv.slice(2);
const task = revisionTaskSchema.parse(JSON.parse(readFileSync(taskFile!, "utf8")));
const repo = "/workspace/base.git";
const git = (args: string[], input?: string) => execFileSync("git", args, {
  cwd: repo, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
}).trim();
const entry = git(["ls-tree", task.baseCommit, "--", task.path]);
if (!entry.startsWith("100644 blob ")) throw new Error("Approved base scenario is not a regular file.");
const source = git(["show", `${task.baseCommit}:${task.path}`]);
if (!responseFile) {
  process.stdout.write(source);
} else {
  const body = readFileSync(responseFile, "utf8");
  const blob = git(["hash-object", "-w", "--stdin"], body);
  git(["read-tree", task.baseCommit]);
  git(["update-index", "--cacheinfo", "100644", blob, task.path]);
  const tree = git(["write-tree"]);
  const candidate = git(["-c", "user.name=Scenario Revision", "-c", "user.email=scenario-revision@localhost",
    "-c", "commit.gpgSign=false", "commit-tree", tree, "-p", task.baseCommit, "-m", "Propose scenario revision"]);
  const validator = fileURLToPath(new URL("./check-scenario-revision.ts", import.meta.url));
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), validator, taskFile!, candidate], {
    cwd: repo, encoding: "utf8", env: { ...process.env, SCENARIO_REVISION_STATUS_JSON: "1" },
  });
  if (result.error || result.signal) throw new Error("Scenario validator was interrupted.");
  if (result.status !== 0) {
    const failure = JSON.parse(result.stderr);
    process.stdout.write(JSON.stringify({ ok: false, failure }));
  } else {
    const ref = "refs/heads/candidate";
    const bundle = join(tmpdir(), "scenario.bundle");
    git(["update-ref", ref, candidate]);
    try {
      git(["bundle", "create", bundle, ref, `^${task.baseCommit}`]);
      process.stdout.write(JSON.stringify({
        ok: true, report: JSON.parse(result.stdout), bundle: readFileSync(bundle).toString("base64"),
      }));
    } finally {
      rmSync(bundle, { force: true });
    }
  }
}
