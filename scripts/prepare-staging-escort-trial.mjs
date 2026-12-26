import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [confirmedDay] = process.argv.slice(2);
const now = Date.now();
const dayMs = 86_400_000;
const boundary = Math.floor((now - 19 * 3_600_000) / dayMs) * dayMs + 19 * 3_600_000;
const previousDay = new Date(boundary - 19 * 3_600_000).toISOString().slice(0, 10);
if (confirmedDay !== previousDay) throw new Error("Expected the latest finished world day, confirmed in the staging Evolution Worker logs.");

const raw = readFileSync("apps/evolution/wrangler.jsonc", "utf8");
const config = JSON.parse(raw.slice(raw.indexOf("{")));
if (config.name !== "mcp-quest-evolution" || config.services.length !== 1 ||
    config.services[0].service !== "mcp-quest-game" ||
    JSON.stringify(config.triggers.crons) !== JSON.stringify(["0 19 * * *"])) {
  throw new Error("Expected the staging Worker and its normal Cron.");
}
delete config.env;
const save = (name) => writeFileSync(`apps/evolution/.${name}.json`, JSON.stringify(config, null, 2), { flag: "wx" });
save("escort-normal");
config.main = "../../scripts/stage-escort-trial.ts";
config.triggers.crons.push("*/2 * * * *");
const maxInput = 48_000;
const maxOutput = 32_000;
const inputPrice = 1500;
const outputPrice = 7500;
const reservedNanos = 2 * (maxInput * inputPrice + maxOutput * outputPrice);
if (reservedNanos > 1_000_000_000) throw new Error("Reserved cost exceeds the daily limit.");
console.log("Worst-case reservation (nanodollars)", reservedNanos);
Object.assign(config.vars, {
  DEVELOPMENT_LIVE_TRIAL: "1",
  TRIAL_COMMIT: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  TRIAL_PREVIOUS_DAY: previousDay,
  LLM_DEVELOPMENT_TOKEN_BUDGET: "160000",
  LLM_DEVELOPMENT_CALL_LIMIT: "2",
  LLM_DEVELOPMENT_COST_NANODOLLARS: "1000000000",
  LLM_DEVELOPMENT_TIME_MS: "600000",
  LLM_DEVELOPMENT_INPUT_NANODOLLARS_PER_TOKEN: String(inputPrice),
  LLM_DEVELOPMENT_OUTPUT_NANODOLLARS_PER_TOKEN: String(outputPrice),
});
save("escort-trial");
