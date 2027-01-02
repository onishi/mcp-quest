/**
 * 本番の確認、反映、前の版への復帰。GitHub Actions の「本番に反映（手動）」から呼ぶ。
 *
 *   npx tsx scripts/deploy-production.ts check|game|all|rollback
 *
 * リポジトリが公開なので、作成者のメールアドレスを含む wrangler の出力をログに出さない。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const SITE = "https://mcp-quest.wagaya.org";
const GAME = { dir: "apps/game", worker: "mcp-quest-game-production" };
const EVOLUTION = { dir: "apps/evolution", worker: "mcp-quest-evolution-production" };
type App = typeof GAME;

export type Deployment = { created_on: string; versions: { version_id: string; percentage: number }[] };

export type Deps = {
  /** wrangler を app の場所で動かし、標準出力を返す */
  wrangler: (app: App, args: string[]) => string;
  /** アップロードして、wrangler が書いた結果（ndjson）を返す */
  upload: (app: App, args: string[]) => string;
  /** デプロイ後の確認。失敗したら例外 */
  smoke: () => void;
  wait: (ms: number) => Promise<unknown>;
  log: (message: string) => void;
  now: () => Date;
  commit: string;
};

/** すべてのアクセスを受けている版。複数の版に分かれているときは undefined */
export function soleVersion(deployment: Deployment): string | undefined {
  return deployment.versions.length === 1 ? deployment.versions[0]!.version_id : undefined;
}

export function findPreviousVersion(deployments: Deployment[], current: string): string | undefined {
  return [...deployments]
    .sort((a, b) => b.created_on.localeCompare(a.created_on))
    .map(soleVersion)
    .find((id) => id !== undefined && id !== current);
}

export function readUploadedVersionId(ndjson: string, worker: string): string {
  const entry = ndjson
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type?: string; version_id?: string; worker_name?: string })
    .find((e) => e.type === "version-upload");
  if (!entry?.version_id) throw new Error("新しい版の ID を読めませんでした");
  if (entry.worker_name !== worker) throw new Error(`対象の Worker が違います: ${entry.worker_name}`);
  return entry.version_id;
}

/** 日次処理（04:00 JST）の前後。途中で game を入れ替えない */
export function nearDailyRun(now: Date): boolean {
  const minutes = (now.getUTCHours() * 60 + now.getUTCMinutes() + 9 * 60) % (24 * 60);
  return minutes >= 3 * 60 + 45 && minutes < 5 * 60;
}

const publish = (deps: Deps, app: App, versionId: string) =>
  deps.wrangler(app, ["versions", "deploy", `${versionId}@100%`, "--name", app.worker, "--yes"]);

function status(deps: Deps, app: App): Deployment {
  const current = JSON.parse(deps.wrangler(app, ["deployments", "status", "--name", app.worker, "--json"])) as Deployment;
  const versions = current.versions.map((v) => `${v.version_id} (${v.percentage}%)`).join(", ");
  deps.log(`${app.worker}: ${versions} / ${current.created_on}`);
  return current;
}

async function smokeWithRetry(deps: Deps) {
  for (let attempt = 1; ; attempt++) {
    await deps.wait(15_000);
    try {
      return deps.smoke();
    } catch (e) {
      if (attempt === 2) throw e;
      deps.log("確認に失敗しました。もう一度確かめます。");
    }
  }
}

async function deploy(deps: Deps, apps: App[], previousGame: string | undefined) {
  deps.log("== 新しい版をアップロード（まだ公開しない）");
  const uploaded = apps.map((app) => ({
    app,
    versionId: readUploadedVersionId(
      deps.upload(app, ["versions", "upload", "--env", "production", "--message", `GitHub Actions ${deps.commit}`.trim()]),
      app.worker,
    ),
  }));

  // evolution は game の入口を呼ぶので、game を公開して確かめてから出す
  for (const { app, versionId } of uploaded) {
    deps.log(`== 公開: ${app.worker} ${versionId}`);
    publish(deps, app, versionId);
    if (app !== GAME) continue;
    try {
      await smokeWithRetry(deps);
    } catch (e) {
      if (!previousGame) throw e;
      publish(deps, GAME, previousGame);
      throw new Error(`game を前の版 ${previousGame} に戻しました。ほかは公開していません。`, { cause: e });
    }
  }
  deps.log("反映が終わりました。");
}

async function rollback(deps: Deps, current: string | undefined) {
  if (!current) throw new Error("複数の版が公開中なので、自動では戻せません");
  const list = JSON.parse(deps.wrangler(GAME, ["deployments", "list", "--name", GAME.worker, "--json"])) as Deployment[];
  const previous = findPreviousVersion(list, current);
  if (!previous) throw new Error("戻せる前の版が見つかりません");
  publish(deps, GAME, previous);
  await smokeWithRetry(deps);
  deps.log(`game を前の版 ${previous} に戻しました。世界のデータは変えていません。`);
}

export async function runProduction(mode: string | undefined, deps: Deps): Promise<void> {
  if (mode !== "check" && mode !== "game" && mode !== "all" && mode !== "rollback")
    throw new Error("Usage: deploy-production.ts check|game|all|rollback");
  if ((mode === "game" || mode === "all") && nearDailyRun(deps.now()))
    throw new Error("日次処理の前後（03:45〜05:00 JST）は反映しません。05:00 を過ぎてから実行してください。");

  deps.log("== 本番の状態");
  const game = soleVersion(status(deps, GAME));
  status(deps, EVOLUTION);

  if (mode === "rollback") return rollback(deps, game);
  if (mode !== "check") return deploy(deps, mode === "all" ? [GAME, EVOLUTION] : [GAME], game);
  deps.smoke();
  deps.log("確認だけで終わります。本番は変えていません。");
}

function run(command: string, args: string[], options: { cwd?: string; env?: Record<string, string>; show?: boolean } = {}): string {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: { ...process.env, ...options.env },
    stdio: ["ignore", options.show ? "inherit" : "pipe", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`失敗しました: ${command} ${args.slice(0, 3).join(" ")}`);
  return result.stdout ?? "";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const wrangler = ["--no-install", "wrangler"];
  await runProduction(process.argv[2], {
    wrangler: (app, args) => run("npx", [...wrangler, ...args], { cwd: app.dir }),
    upload: (app, args) => {
      const output = path.join(mkdtempSync(path.join(tmpdir(), "mcp-quest-deploy-")), "wrangler.ndjson");
      run("npx", [...wrangler, ...args], { cwd: app.dir, env: { WRANGLER_OUTPUT_FILE_PATH: output }, show: true });
      return readFileSync(output, "utf8");
    },
    smoke: () => void run("npx", ["--no-install", "tsx", "scripts/smoke.ts"], { env: { BASE_URL: SITE }, show: true }),
    wait: sleep,
    log: (message) => console.log(message),
    now: () => new Date(),
    commit: process.env.GITHUB_SHA ?? "",
  }).catch((e: Error) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
