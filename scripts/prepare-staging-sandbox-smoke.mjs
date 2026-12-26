/** Generate a temporary staging-only Wrangler config. Run from the repository root. */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [runId] = process.argv.slice(2);
if (!runId || !/^issue9-[a-z0-9-]+$/.test(runId)) throw new Error("Expected a unique issue9-* test ID.");
const raw = readFileSync("apps/evolution/wrangler.jsonc", "utf8");
const config = JSON.parse(raw.slice(raw.indexOf("{")));
if (config.name !== "mcp-quest-evolution" ||
  config.services.length !== 1 || config.services[0].service !== "mcp-quest-game") {
  throw new Error("Expected the staging Evolution Worker and DailyGate.");
}
const path = "world/scenarios/goblin_village.json";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
config.main = "../../scripts/stage-development-sandbox.ts";
config.triggers.crons.push("*/2 * * * *");
// The temporary file cannot select production.
delete config.env;
Object.assign(config.vars, {
  LLM_DEVELOPMENT_TOKEN_BUDGET: "160000",
  LLM_DEVELOPMENT_CALL_LIMIT: "2",
  LLM_DEVELOPMENT_COST_NANODOLLARS: "1000000000",
  LLM_DEVELOPMENT_TIME_MS: "600000",
  LLM_DEVELOPMENT_INPUT_NANODOLLARS_PER_TOKEN: "1500",
  LLM_DEVELOPMENT_OUTPUT_NANODOLLARS_PER_TOKEN: "7500",
  SMOKE_TASK: JSON.stringify({ taskId: runId, baseCommit: git("rev-parse", "HEAD"), path, handoff: "staging sandbox smoke" }),
});
writeFileSync("apps/evolution/.issue9-smoke.json", JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
