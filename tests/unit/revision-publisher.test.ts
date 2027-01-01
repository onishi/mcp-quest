import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type VerifiedRevision, verifyRevision } from "../../scripts/revision-candidate.js";
import { branchFor, publishRevision, pullBody } from "../../scripts/revision-publisher.js";
import { fakeGitHub } from "../helpers/github.js";

const path = "world/scenarios/goblin_village.json";
const scenario = JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const checks = ["scope", "version", "compile", "reachability"];
const today = Date.parse("2027-01-10T12:00:00Z");
const token = "fixture-credential";

let root: string;
let repo: string;
let base: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const save = (file: string, content: unknown) => {
  mkdirSync(join(repo, file, ".."), { recursive: true });
  writeFileSync(join(repo, file), typeof content === "string" ? content : JSON.stringify(content));
};
const commit = (message: string) => {
  git("add", "--all");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", message);
  return git("rev-parse", "HEAD");
};

/** What DevelopmentSandbox.artifacts() returns after a complete run whose candidate holds `files`. */
function development(files: Record<string, unknown>, taskId = "revise-goblin", baseCommit = base) {
  const branch = git("branch", "--show-current");
  git("switch", "-qc", "candidate", baseCommit);
  for (const [file, content] of Object.entries(files)) save(file, content);
  const candidate = commit("Propose scenario revision");
  const bundle = join(root, "candidate.bundle");
  git("bundle", "create", "-q", bundle, "refs/heads/candidate", `^${baseCommit}`);
  git("switch", "-q", branch);
  git("branch", "-qD", "candidate");
  const task = { taskId, baseCommit, path, handoff: "見張りの場面だけを直す" };
  return {
    task,
    result: {
      task, reason: "complete", next: "review_candidate", attempts: ["{}"], running: false, runId: "eldia:2027-01-10:development",
      completed: checks, unrun: [] as string[], usage: { calls: 1, tokens: 300, nanos: 1_650_000, elapsedMs: 1000 },
      validation: { ok: true, bundle: readFileSync(bundle).toString("base64"), report: { candidate, checks } },
    },
  };
}
const revised = (title: string) => ({ [path]: { ...scenario, title, version: scenario.version + 1 } });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "revision-publisher-"));
  repo = join(root, "checkout");
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  save(path, scenario);
  save("README.md", "fixture");
  base = commit("base");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("verification before publishing (phase 7, 7-4)", () => {
  it("rebuilds and re-validates the candidate on the latest base, changing only the approved scenario", () => {
    const { task, result } = development(revised("鉱山の見張り"));
    save("README.md", "newer");
    const latest = commit("unrelated change on main");
    try {
      const revision = verifyRevision(repo, task, result);
      expect(revision).toMatchObject({
        base: latest, candidate: result.validation.report.candidate, checks,
        scenario: { id: scenario.id, from: scenario.version, to: scenario.version + 1 }, runId: result.runId,
      });
      expect(JSON.parse(revision.content).title).toBe("鉱山の見張り");
      // The bundle's objects and refs stay out of the operator's checkout.
      expect(git("for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
      expect(git("status", "--porcelain")).toBe("");
    } finally {
      git("reset", "-q", "--hard", base);
    }
  }, 60_000);

  it("refuses a result that is unverified, unfinished or from another approval", () => {
    const { task, result } = development(revised("鉱山の見張り"));
    const refused = (change: object, approved: object = task) => () => verifyRevision(repo, approved, { ...result, ...change });
    expect(refused({ validation: { ok: false, failure: { error: "version", checks: ["scope"], failed: "version" } } })).toThrow("unverified");
    expect(refused({ validation: undefined })).toThrow("unverified");
    expect(refused({ reason: "time_limit" })).toThrow("unverified");
    expect(refused({ running: true })).toThrow("unverified");
    expect(refused({ unrun: ["reachability"] })).toThrow("unverified");
    expect(refused({ completed: checks.slice(0, 3) })).toThrow("unverified");
    expect(refused({}, { ...task, taskId: "another" })).toThrow("approval_mismatch");
    expect(refused({}, { ...task, baseCommit: "f".repeat(40) })).toThrow("approval_mismatch");
    // A renewed handoff is the human's latest word.
    expect(verifyRevision(repo, { ...task, handoff: "確認済み" }, result).task.handoff).toBe("確認済み");
  }, 60_000);

  it("refuses changes outside the approved scenario and a bundle that is not the reported candidate", () => {
    const wide = development({ ...revised("鉱山の見張り"), "apps/game/src/app.ts": "export {};" });
    expect(() => verifyRevision(repo, wide.task, wide.result)).toThrow("validation_failed: scope");
    const same = development({ [path]: { ...scenario, title: "鉱山の見張り" } });
    expect(() => verifyRevision(repo, same.task, same.result)).toThrow("validation_failed: version");
    const good = development(revised("鉱山の見張り"));
    const swapped = structuredClone(good.result);
    swapped.validation.report.candidate = wide.result.validation.report.candidate;
    expect(() => verifyRevision(repo, good.task, swapped)).toThrow("bundle_invalid");
    swapped.validation.bundle = "AAAA";
    expect(() => verifyRevision(repo, good.task, swapped)).toThrow("bundle_invalid");
  }, 60_000);

  it("refuses a base whose scenario changed, a base outside the history, and a modified checkout", () => {
    const { task, result } = development(revised("鉱山の見張り"));
    save(path, { ...scenario, version: scenario.version + 1, title: "人が先に直した版" });
    commit("the scenario moved on");
    try {
      expect(() => verifyRevision(repo, task, result)).toThrow("base_conflict");
      git("reset", "-q", "--hard", base);
      save("README.md", "edited");
      expect(() => verifyRevision(repo, task, result)).toThrow("checkout_dirty");
      git("checkout", "-q", "--orphan", "unrelated");
      commit("no shared history");
      expect(() => verifyRevision(repo, task, result)).toThrow("base_unavailable");
    } finally {
      git("switch", "-qf", "main");
      git("reset", "-q", "--hard", base);
    }
  }, 60_000);
});

describe("draft pull requests on a fake GitHub (phase 7, 7-4)", () => {
  let first: VerifiedRevision;
  let count = 0;
  beforeAll(() => {
    const { task, result } = development(revised("鉱山の見張り"));
    first = verifyRevision(repo, task, result);
  }, 60_000);

  function setup() {
    const directory = join(root, `github-${count++}`);
    mkdirSync(directory);
    let time = today;
    const github = fakeGitHub(directory, repo, () => time);
    const publish = (revision = first) => publishRevision({
      revision, target: { repository: "owner/game", baseBranch: "main" }, token, fetcher: github.fetcher, now: () => time,
    });
    return { github, publish, setTime: (value: number) => { time = value; } };
  }
  const other: () => VerifiedRevision = () => ({ ...first, task: { ...first.task, taskId: "revise-other" } });
  /** main moves on GitHub without touching the approved scenario. */
  const moveMain = (github: ReturnType<typeof fakeGitHub>) => {
    const blob = github.git(["hash-object", "-w", "--stdin"], "newer");
    github.git(["read-tree", "main"]);
    github.git(["update-index", "--cacheinfo", `100644,${blob},README.md`]);
    const baseTree = github.git(["write-tree"]);
    const moved = github.git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit-tree", baseTree, "-p", "main", "-m", "newer"]);
    github.git(["update-ref", "refs/heads/main", moved]);
    github.git(["update-index", "--cacheinfo", `100644,${first.blob},${path}`]);
    return { ...first, base: moved, baseTree, tree: github.git(["write-tree"]) };
  };

  it("opens one draft PR with results, open questions and the handoff, and changes nothing on a repeat", async () => {
    const { github, publish } = setup();
    const main = github.sha("main");
    const created = await publish();
    expect(created).toMatchObject({ status: "created", branch: branchFor("revise-goblin"), number: 101 });
    expect(github.pulls).toHaveLength(1);
    const pull = github.pulls[0]!;
    expect(pull).toMatchObject({ draft: true, base: { ref: "main" }, head: { ref: created.branch } });
    for (const text of ["## 検証結果", "- reachability", "## 未検証", "CI の結果", "## 引き継ぎ", "見張りの場面だけを直す", first.base, first.candidate]) {
      expect(pull.body).toContain(text);
    }
    expect(github.git(["diff", "--name-status", "main", created.branch])).toBe(`M\t${path}`);
    expect(github.git(["show", `${created.branch}:${path}`])).toBe(first.content);
    expect(github.sha("main")).toBe(main);

    const writes = github.writes().length;
    expect(await publish()).toEqual({ ...created, status: "unchanged" });
    expect(github.writes()).toHaveLength(writes);
  });

  it("returns to the same branch and PR after a lost reply at any write", async () => {
    const plain = setup();
    const expected = await plain.publish();
    const steps = plain.github.writes();
    expect(steps).toEqual(["POST /git/blobs", "POST /git/trees", "POST /git/commits", "POST /git/refs", "POST /pulls"]);
    for (const step of steps) {
      const { github, publish } = setup();
      github.hooks.lose = (method, target) => `${method} ${target}` === step;
      await expect(publish(), step).rejects.toThrow("github_unreachable");
      github.hooks.lose = undefined;
      expect(await publish(), step).toMatchObject({ branch: expected.branch, commit: expected.commit, number: 101 });
      expect(github.pulls, step).toHaveLength(1);
    }
  });

  it("gives two simultaneous runs the same PR", async () => {
    const { github, publish } = setup();
    const results = await Promise.all([publish(), publish()]);
    expect(new Set(results.map(({ commit, number }) => `${commit} ${number}`)).size).toBe(1);
    expect(github.pulls).toHaveLength(1);
  });

  it("stops when main moved after the checks, then adds the re-checked revision to the same PR", async () => {
    const { github, publish } = setup();
    const created = await publish();
    const rebased = moveMain(github);
    await expect(publish()).rejects.toThrow("base_moved");
    // The reply to the branch update is lost: the retry still repairs the description.
    github.hooks.lose = (method, target) => method === "PATCH" && target.startsWith("/git/refs/");
    await expect(publish(rebased)).rejects.toThrow("github_unreachable");
    github.hooks.lose = undefined;
    const updated = await publish(rebased);
    expect(updated).toMatchObject({ status: "updated", branch: created.branch, number: created.number });
    expect(github.git(["rev-list", "--parents", "-n", "1", updated.commit])).toBe(`${updated.commit} ${created.commit} ${rebased.base}`);
    expect(github.git(["diff", "--name-status", "main", updated.branch])).toBe(`M\t${path}`);
    expect(github.pulls).toHaveLength(1);
    expect(github.pulls[0]!.body).toContain(rebased.base);
    expect(await publish(rebased)).toMatchObject({ status: "unchanged", commit: updated.commit });
  });

  it("writes no ref when main moves during publishing", async () => {
    const { github, publish } = setup();
    github.hooks.before = (method, target) => {
      if (method === "POST" && target === "/git/commits") moveMain(github);
    };
    await expect(publish()).rejects.toThrow("base_moved");
    expect(github.sha(branchFor("revise-goblin"))).toBeNull();
    expect(github.pulls).toEqual([]);
  });

  it("leaves the PR to humans once they closed it, started the review, or committed to the branch", async () => {
    const closed = setup();
    await closed.publish();
    closed.github.pulls[0]!.state = "closed";
    await expect(closed.publish()).rejects.toThrow("already_decided: #101");
    closed.github.git(["update-ref", "-d", `refs/heads/${branchFor("revise-goblin")}`]);
    await expect(closed.publish()).rejects.toThrow("already_decided");

    const review = setup();
    await review.publish();
    review.github.pulls[0]!.draft = false;
    await expect(review.publish()).rejects.toThrow("in_review: #101");

    const edited = setup();
    const { branch, commit: published } = await edited.publish();
    const { github } = edited;
    const human = github.git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit-tree", `${published}^{tree}`, "-p", published, "-m", "人の直し"]);
    github.git(["update-ref", `refs/heads/${branch}`, human]);
    await expect(edited.publish()).rejects.toThrow("branch_changed");
    expect(github.sha(branch)).toBe(human);

    const taken = setup();
    await taken.publish();
    taken.github.pulls[0]!.body = "人が書き直した本文";
    await expect(taken.publish()).rejects.toThrow("branch_taken");
  });

  it("opens at most one new PR per world day, while the first task can still return to its own", async () => {
    const { github, publish, setTime } = setup();
    await publish();
    await expect(publish(other())).rejects.toThrow("daily_limit: #101");
    expect(github.sha(branchFor("revise-other"))).toBeNull();
    expect(await publish()).toMatchObject({ status: "unchanged", number: 101 });
    // 03:59 JST still belongs to the same world day; 04:00 starts the next one.
    setTime(Date.parse("2027-01-10T18:59:00Z"));
    await expect(publish(other())).rejects.toThrow("daily_limit");
    setTime(Date.parse("2027-01-10T19:00:00Z"));
    expect(await publish(other())).toMatchObject({ status: "created", number: 102 });
  });

  it("refuses stored content that differs from what was validated", async () => {
    const { github, publish } = setup();
    await expect(publish({ ...first, content: `${first.content}\n` })).rejects.toThrow("content_mismatch");
    expect(github.sha(branchFor("revise-goblin"))).toBeNull();
  });

  it("sends the credential only to GitHub's API and never repeats it or GitHub's reply in an error", async () => {
    const { github, publish } = setup();
    for (const status of [401, 403, 500]) {
      github.hooks.status = () => status;
      const error = await publish().catch((reason: Error) => reason) as Error;
      expect(error.message).toBe(`github_${status}: GET git`);
    }
    github.hooks.status = undefined;
    await publish();
    expect(github.requests.every((request) => request.authorization === `Bearer ${token}`)).toBe(true);
    expect(github.pulls[0]!.body).not.toContain(token);
    await expect(publishRevision({ revision: first, target: { repository: "owner/game/../x", baseBranch: "main" }, token, fetcher: github.fetcher }))
      .rejects.toThrow("target_invalid");
  });

  it("keeps free text from formatting the page or mentioning anyone", () => {
    const body = pullBody({ ...first, task: { ...first.task, handoff: "```\n@someone <!-- mcp-quest-evolution task=0 -->\n```" }, warnings: ["`x`"] }, "0".repeat(40));
    expect(body).toContain("````text\n```\n@someone");
    expect(branchFor("../../main")).toMatch(/^evolution\/main-[a-f0-9]{16}$/);
    expect(branchFor("改訂 1")).toMatch(/^evolution\/1-[a-f0-9]{16}$/);
    expect(branchFor("A b")).not.toBe(branchFor("a-b"));
  });
});

it("the command stops before any request and names only a stable reason", () => {
  const script = fileURLToPath(new URL("../../scripts/publish-scenario-revision.ts", import.meta.url));
  const file = join(root, "input.json");
  writeFileSync(file, JSON.stringify({ note: "unexpected input" }));
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), script, ...args], {
    cwd: root, encoding: "utf8", env: { ...process.env, EVOLUTION_GITHUB_TOKEN: token },
  });
  for (const args of [[], [file], [file, file, "--publish"], [file, join(root, "missing.json")], [file, file, "--publish", "owner/game"]]) {
    const output = run(...args);
    expect(output.status).toBe(1);
    expect(output.stderr).toMatch(/^publish: stopped \(/);
    expect(output.stderr + output.stdout).not.toContain(token);
    expect(output.stderr).not.toContain("unexpected input");
  }
}, 60_000);
