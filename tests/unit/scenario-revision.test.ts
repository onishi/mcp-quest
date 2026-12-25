import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { expect, it } from "vitest";

const path = "world/scenarios/goblin_village.json";
const scenario = JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const script = fileURLToPath(new URL("../../scripts/check-scenario-revision.ts", import.meta.url));

it("validates committed revisions against the approved task and scenario rules", () => {
  const cwd = mkdtempSync(join(tmpdir(), "scenario-revision-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const save = (content: unknown) => writeFileSync(join(cwd, path), JSON.stringify(content));
    const commit = () => {
      git("add", "--all");
      git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
      return git("rev-parse", "HEAD");
    };
    git("init", "-q");
    mkdirSync(join(cwd, "world/scenarios"), { recursive: true });
    save(scenario);
    const baseCommit = commit();
    const taskFile = "task.json";
    const task = { taskId: "test-7-1", baseCommit, path, handoff: "検証の続き" };
    const validate = (candidate: string, ...options: string[]) => {
      writeFileSync(join(cwd, taskFile), JSON.stringify(task));
      return spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), script, taskFile, candidate, ...options], { cwd, encoding: "utf8" });
    };

    save({ ...scenario, title: "鉱山の見張り" });
    const unchangedVersion = validate(commit());
    expect(unchangedVersion.status).toBe(1);
    expect(unchangedVersion.stderr).toContain("version must increase");

    rmSync(join(cwd, taskFile));
    const revision = { ...scenario, title: "鉱山の見張り", version: scenario.version + 1 };
    save(revision);
    const candidate = commit();
    const report = join(cwd, ".git", "revision-report.json");
    const accepted = validate(candidate, report);
    expect(accepted.status, accepted.stderr).toBe(0);
    expect(JSON.parse(accepted.stdout)).toMatchObject({ ...task, scenario: { id: scenario.id, version: revision.version } });

    expect(readFileSync(report, "utf8")).toBe(accepted.stdout);
    expect(validate(candidate, report).status).toBe(1);
    expect(readFileSync(report, "utf8")).toBe(accepted.stdout);

    rmSync(join(cwd, taskFile));
    save({ ...revision, nodes: [] });
    const rejectedReport = join(cwd, ".git", "rejected-report.json");
    const invalidDsl = validate(commit(), rejectedReport);
    expect(existsSync(rejectedReport)).toBe(false);
    expect(invalidDsl.status).toBe(1);
    expect(invalidDsl.stderr).toContain(scenario.id);

    rmSync(join(cwd, taskFile));
    writeFileSync(join(cwd, "unexpected.txt"), "out of scope");
    const outOfScope = validate(commit());
    expect(outOfScope.status).toBe(1);
    expect(outOfScope.stderr).toContain("only the approved scenario");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30_000);
