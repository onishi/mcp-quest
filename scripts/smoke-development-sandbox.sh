#!/bin/sh
# Run from the repository root with a running Docker daemon.
set -eu
root=$(pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
sh scripts/prepare-development-image.sh "$scratch/image"
node --input-type=module - "$scratch" "$root" <<'JS'
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const [scratch, root] = process.argv.slice(2);
const path = "world/scenarios/goblin_village.json";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const task = { taskId: "local-smoke", baseCommit: git("rev-parse", "HEAD"), path, handoff: "local smoke" };
writeFileSync(join(scratch, "wrangler.json"), JSON.stringify({
  name: "mcp-quest-sandbox-smoke",
  main: join(root, "scripts/check-development-sandbox.ts"),
  compatibility_date: "2026-11-30",
  compatibility_flags: ["nodejs_compat"],
  containers: [{
    class_name: "DevelopmentSandbox", scheduling_policy: "durable_object",
    images: { workspace: { dockerfile: "./image/Dockerfile", build_context: "./image" } },
  }],
  durable_objects: { bindings: [
    { name: "LEDGER", class_name: "EvolutionLedger" },
    { name: "SANDBOX", class_name: "DevelopmentSandbox" },
  ] },
  exports: {
    EvolutionLedger: { type: "durable-object", storage: "sqlite" },
    DevelopmentSandbox: { type: "durable-object", storage: "sqlite" },
  },
  vars: {
    LLM_DEVELOPMENT_TOKEN_BUDGET: "160000", LLM_DEVELOPMENT_CALL_LIMIT: "2",
    LLM_DEVELOPMENT_COST_NANODOLLARS: "1000000000",
    LLM_DEVELOPMENT_INPUT_NANODOLLARS_PER_TOKEN: "1500",
    LLM_DEVELOPMENT_OUTPUT_NANODOLLARS_PER_TOKEN: "7500",
    LLM_DEVELOPMENT_TIME_MS: process.env.DEVELOPMENT_SMOKE_TIMEOUT === "1" ? "1000" : "600000",
    SMOKE_TIMEOUT: process.env.DEVELOPMENT_SMOKE_TIMEOUT ?? "0",
    DEVELOPMENT_LOCAL_NETNS: "1",
    SMOKE_TASK: JSON.stringify(task), SMOKE_SCENARIO: git("show", "HEAD:" + path),
  },
}));
JS
"$root/node_modules/.bin/wrangler" dev --local --test-scheduled --ip 127.0.0.1 \
  --port "${DEVELOPMENT_SMOKE_PORT:-8797}" --persist-to "$scratch/state" --config "$scratch/wrangler.json"
