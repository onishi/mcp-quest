import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const [tail, resultDir] = process.argv.slice(2);
const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const deadline = Date.now() + 14 * 60_000;
while (Date.now() < deadline) {
  // Wrangler emits a stream of indented JSON records, with top-level braces on separate lines.
  const log = readFileSync(tail, "utf8");
  for (const raw of log.matchAll(/^\{\r?\n[\s\S]*?^\}\r?$/gm)) {
    const event = JSON.parse(raw[0]);
    for (const entry of event.logs ?? []) {
      const [marker, payload] = entry.message ?? [];
      if (marker === "escort-trial-blocked") throw new Error("The latest staging daily run is still pending.");
      if (marker !== "escort-trial-result") continue;
      const result = JSON.parse(payload);
      writeFileSync(join(resultDir, "result.json"), JSON.stringify(result, null, 2) + "\n");
      if (result.baseCommit === head && result.trigger) {
        const path = "world/scenarios/escort_herbs.json";
        const original = readFileSync(path, "utf8");
        const scenario = JSON.parse(original);
        scenario.version++;
        scenario.triggers.push(result.trigger);
        writeFileSync(join(resultDir, "candidate.json"), JSON.stringify(scenario, null, 2) + "\n");
        const diff = spawnSync("diff", ["-u", "--label", "a/" + path, "--label", "b/" + path,
          path, join(resultDir, "candidate.json")], { encoding: "utf8" });
        if (diff.status !== 1) throw new Error("Could not produce the candidate diff.");
        writeFileSync(join(resultDir, "candidate.diff"), diff.stdout);
      }
      if (result.running || result.reason === "cleanup_failed") throw new Error("Sandbox shutdown requires operator verification.");
      process.exit(0);
    }
  }
  await setTimeout(3000);
}
throw new Error("Staging trial result did not arrive before the deadline.");
