/**
 * Publish a verified development result as a draft pull request (phase 7, 7-4).
 * Usage: node --import tsx scripts/publish-scenario-revision.ts TASK.json RESULT.json [--publish OWNER/REPO]
 * Without --publish it only checks and prints the pull request it would open; no credential is read.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { PublishStop, verifyRevision } from "./revision-candidate.js";
import { branchFor, publishRevision, pullBody, pullTitle } from "./revision-publisher.js";

try {
  // Take the credential out of the environment first, so no child process can inherit it.
  const token = process.env.EVOLUTION_GITHUB_TOKEN;
  delete process.env.EVOLUTION_GITHUB_TOKEN;
  const [taskFile, resultFile, flag, repository, ...extra] = process.argv.slice(2);
  if (!taskFile || !resultFile || extra.length || (flag !== undefined && (flag !== "--publish" || !repository))) {
    throw new PublishStop("usage", "TASK.json RESULT.json [--publish OWNER/REPO]");
  }
  const read = (file: string): unknown => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw new PublishStop("input_invalid", file);
    }
  };
  const revision = verifyRevision(fileURLToPath(new URL("..", import.meta.url)), read(taskFile), read(resultFile));
  if (!flag) {
    console.log(`確認だけ行いました。ブランチ: ${branchFor(revision.task.taskId)}\n\n# ${pullTitle(revision)}\n\n${pullBody(revision, "未作成")}`);
  } else {
    if (!token) throw new PublishStop("credential_missing", "EVOLUTION_GITHUB_TOKEN");
    console.log(JSON.stringify(await publishRevision({ revision, target: { repository: repository!, baseBranch: "main" }, token })));
  }
} catch (error) {
  // Anything unexpected is reported by kind only: its message could quote an input or a request.
  console.error(`publish: stopped (${error instanceof PublishStop ? error.message : error instanceof Error ? error.name : "unknown"})`);
  process.exitCode = 1;
}
