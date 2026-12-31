/**
 * Hand a verified revision to humans as a draft pull request (phase 7, 7-4).
 * The only code that holds a GitHub credential. It never merges, never force-pushes and never
 * writes to the base branch. Every write can be repeated: the branch comes from the task ID and
 * the commit from its content, so a retry after a lost reply returns to the same branch and PR.
 */
import { createHash } from "node:crypto";
import { worldDay } from "../apps/evolution/src/ledger.js";
import { PublishStop, type VerifiedRevision } from "./revision-candidate.js";

export interface PublishTarget {
  /** "owner/name" */
  repository: string;
  baseBranch: string;
}

export interface PublishResult {
  status: "created" | "updated" | "unchanged";
  branch: string;
  commit: string;
  number: number;
  url: string;
}

interface Pull {
  number: number;
  html_url: string;
  state: string;
  draft: boolean;
  body: string | null;
  created_at: string;
  head: { ref: string };
}
interface Commit {
  sha: string;
  message: string;
  tree: { sha: string };
}

const branchPrefix = "evolution/";
const author = { name: "MCP Quest Evolution", email: "evolution@mcp-quest.invalid" };

/** A task ID is free text, so the PR and commits carry its digest and the branch adds a readable part. */
export function taskKey(taskId: string) {
  return createHash("sha256").update(taskId).digest("hex").slice(0, 16);
}

export function branchFor(taskId: string) {
  const slug = taskId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return `${branchPrefix}${slug ? `${slug}-` : ""}${taskKey(taskId)}`;
}

const taskMarker = (taskId: string) => `<!-- mcp-quest-evolution task=${taskKey(taskId)} -->`;
const commitMarker = (commit: string) => `<!-- mcp-quest-evolution commit=${commit} -->`;
const taskTrailer = (taskId: string) => `Evolution-Task: ${taskKey(taskId)}`;

/** Free text goes into a fence longer than any it contains, so it can neither format the page nor mention anyone. */
function fenced(text: string) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text.trim() || "（なし）"}\n${fence}`;
}

export function pullTitle(revision: VerifiedRevision) {
  const { id, from, to } = revision.scenario;
  return `シナリオ改訂案: ${id} v${from} → v${to}`;
}

export function pullBody(revision: VerifiedRevision, commit: string) {
  const { task, base, candidate, checks, warnings, usage, runId } = revision;
  return `運営が承認したタスクの改訂案です。自動で作った下書きで、採用、マージ、デプロイは人が決めます。採用は1日1件までです。

- 対象: \`${task.path}\`
- ベース: ${base}
- 承認時のベース: ${task.baseCommit}
- 開発ジョブの候補: ${candidate}

## 検証結果

次の検査を、開発ジョブの中と、このベースの上でもう一度行い、どちらも成功しました。

${checks.map((check) => `- ${check}`).join("\n")}

検証器の警告:

${fenced(warnings.join("\n").slice(0, 4000))}

## 未検証

- この PR の CI の結果（下の Checks で確認）
- 改訂前の版で始めた冒険が、そのまま続けられること
- 文章の質、遊びやすさ、実際のプレイ
- ステージングと本番での動き

## 引き継ぎ

タスク:

${fenced(task.taskId.slice(0, 200))}

承認時の指示:

${fenced(task.handoff.slice(0, 8000))}

- 実行: ${runId && /^[a-z0-9_:-]+$/.test(runId) ? `\`${runId}\`` : "記録なし"}
- その日の利用量: ${usage ? `呼び出し${usage.calls}回、${usage.tokens}トークン、${(usage.nanos / 1e9).toFixed(4)}ドル（台帳の換算。実請求額ではない）` : "記録なし"}
- 次の操作: 差分と未検証の項目を確かめ、採用するか決める。直すときは、このブランチに積むか、新しいタスクIDで承認する。このブランチに人がコミットを積むと、自動の更新は止まる

${taskMarker(task.taskId)}
${commitMarker(commit)}
`;
}

/** The few GitHub calls publishing needs. Errors carry only a code: never the token, a URL or a response body. */
function client(token: string, repository: string, fetcher: typeof fetch) {
  return async <T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown, allowed: number[] = []): Promise<T | number> => {
    let response: Response;
    try {
      response = await fetcher(`https://api.github.com/repos/${repository}${path}`, {
        method, redirect: "error", signal: AbortSignal.timeout(30_000),
        headers: {
          accept: "application/vnd.github+json", authorization: `Bearer ${token}`,
          "content-type": "application/json", "user-agent": "mcp-quest-evolution", "x-github-api-version": "2022-11-28",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.ok) return await response.json() as T;
    } catch {
      // The write may still have happened. Running the same command again finds it.
      throw new PublishStop("github_unreachable", `${method} ${path.split("/")[1]?.split("?")[0]}`);
    }
    if (allowed.includes(response.status)) return response.status;
    throw new PublishStop(`github_${response.status}`, `${method} ${path.split("/")[1]?.split("?")[0]}`);
  };
}

export async function publishRevision(options: {
  revision: VerifiedRevision;
  target: PublishTarget;
  token: string;
  fetcher?: typeof fetch;
  now?: () => number;
}): Promise<PublishResult> {
  const { revision, target, token, fetcher = fetch, now = Date.now } = options;
  const { repository, baseBranch } = target;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || !/^[A-Za-z0-9_-]+$/.test(baseBranch)) throw new PublishStop("target_invalid");
  if (!token) throw new PublishStop("credential_missing");
  const github = client(token, repository, fetcher);
  const { task } = revision;
  const branch = branchFor(task.taskId);
  const head = `${repository.split("/")[0]}:${branch}`;

  const refSha = async (name: string) => {
    const ref = await github<{ object: { sha: string } }>("GET", `/git/ref/heads/${name}`, undefined, [404]);
    return typeof ref === "number" ? null : ref.object.sha;
  };
  /** The checks above ran on this exact base. If it moved, they must run again. */
  const requireLatestBase = async () => {
    if (await refSha(baseBranch) !== revision.base) throw new PublishStop("base_moved", "Update the checkout and run again.");
  };
  const findPull = async () => {
    const pulls = await github<Pull[]>("GET", `/pulls?state=all&per_page=100&head=${encodeURIComponent(head)}`) as Pull[];
    const own = pulls.filter((pull) => pull.head.ref === branch);
    if (own.some((pull) => !pull.body?.includes(taskMarker(task.taskId)))) throw new PublishStop("branch_taken", "A pull request on this branch is not from this task.");
    // Closing or merging is a human decision about this task, so it is never proposed again.
    const decided = own.find((pull) => pull.state !== "open");
    if (decided) throw new PublishStop("already_decided", `#${decided.number}`);
    return own[0];
  };
  /** At most one task per world day gets a pull request. */
  const requireDailySlot = async () => {
    const recent = await github<Pull[]>("GET", "/pulls?state=all&sort=created&direction=desc&per_page=100") as Pull[];
    const today = worldDay(new Date(now()));
    const other = recent.find((pull) => pull.head.ref.startsWith(branchPrefix) && pull.head.ref !== branch &&
      worldDay(new Date(pull.created_at)) === today);
    if (other) throw new PublishStop("daily_limit", `#${other.number}`);
  };
  const commitOn = async (parents: string[]) => {
    const blob = await github<{ sha: string }>("POST", "/git/blobs", { content: revision.content, encoding: "utf-8" }) as { sha: string };
    const tree = await github<{ sha: string }>("POST", "/git/trees", {
      base_tree: revision.baseTree, tree: [{ path: task.path, mode: "100644", type: "blob", sha: blob.sha }],
    }) as { sha: string };
    // What GitHub stores must be exactly what was validated.
    if (blob.sha !== revision.blob || tree.sha !== revision.tree) throw new PublishStop("content_mismatch");
    const identity = { ...author, date: revision.committedAt };
    const commit = await github<Commit>("POST", "/git/commits", {
      message: `${pullTitle(revision)}\n\n${taskTrailer(task.taskId)}\nEvolution-Base: ${revision.base}\nEvolution-Candidate: ${revision.candidate}\n`,
      tree: tree.sha, parents, author: identity, committer: identity,
    }) as Commit;
    return commit.sha;
  };

  await requireLatestBase();
  let pull = await findPull();
  if (pull && !pull.draft) throw new PublishStop("in_review", `#${pull.number}`);
  if (!pull) await requireDailySlot();

  let commit: string;
  let wrote = false;
  const current = await refSha(branch);
  if (current === null) {
    commit = await commitOn([revision.base]);
    await requireLatestBase();
    const created = await github("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: commit }, [422]);
    // 422: another run created the branch first. The commit is deterministic, so the same content has the same SHA.
    if (created === 422 && await refSha(branch) !== commit) throw new PublishStop("branch_changed");
    wrote = true;
  } else {
    const existing = await github<Commit>("GET", `/git/commits/${current}`) as Commit;
    if (!existing.message.split("\n").includes(taskTrailer(task.taskId))) {
      throw new PublishStop("branch_changed", "The branch head was not written by this process.");
    }
    if (existing.tree.sha === revision.tree) {
      commit = current;
    } else {
      // The base or the candidate moved on. Add to the branch: its history and review comments stay.
      commit = await commitOn([current, revision.base]);
      await requireLatestBase();
      const updated = await github("PATCH", `/git/refs/heads/${branch}`, { sha: commit, force: false }, [422]);
      if (updated === 422 && await refSha(branch) !== commit) throw new PublishStop("branch_changed");
      wrote = true;
    }
  }

  const body = pullBody(revision, commit);
  if (pull) {
    // Also repairs a description left behind when an earlier run stopped after moving the branch.
    if (!pull.body!.includes(commitMarker(commit))) {
      await github("PATCH", `/pulls/${pull.number}`, { title: pullTitle(revision), body });
      wrote = true;
    }
    return { status: wrote ? "updated" : "unchanged", branch, commit, number: pull.number, url: pull.html_url };
  }
  const created = await github<Pull>("POST", "/pulls", { title: pullTitle(revision), head: branch, base: baseBranch, body, draft: true }, [422]);
  if (typeof created !== "number") return { status: "created", branch, commit, number: created.number, url: created.html_url };
  // 422: GitHub allows one open pull request per branch. If another run opened it, return to that one.
  pull = await findPull();
  if (!pull) throw new PublishStop("github_422", "POST pulls");
  return { status: "unchanged", branch, commit, number: pull.number, url: pull.html_url };
}
