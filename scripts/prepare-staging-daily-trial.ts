/**
 * Write apps/evolution/.daily-trial.json. Run from the root of a clean checkout.
 * Usage: node --import tsx scripts/prepare-staging-daily-trial.ts TRIAL_ID
 *        node --import tsx scripts/prepare-staging-daily-trial.ts --check-time
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { deployAllowed, trialConfig } from "./staging-daily-trial-config.js";

const [argument, ...extra] = process.argv.slice(2);
if (!argument || extra.length) throw new Error("Expected a trial ID or --check-time.");
if (argument === "--check-time") {
  if (!deployAllowed(Date.now())) throw new Error("Deploy between 05:00 and 03:15 JST.");
} else {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  // The image holds HEAD's objects and the working tree's validator, so both must be the same version.
  if (git("status", "--porcelain")) throw new Error("Expected a clean checkout.");
  const config = trialConfig(readFileSync("apps/evolution/wrangler.jsonc", "utf8"), argument, git("rev-parse", "HEAD"));
  writeFileSync("apps/evolution/.daily-trial.json", JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
