/**
 * Compile every shipped scenario and print a report. Fails on any error.
 *   npm run check:scenarios
 */
import { compileWorld } from "@mcp-quest/kernel";
import { eldiaWorld } from "@mcp-quest/world";
import { factReachability } from "./fact-reachability.js";

const { scenarios, warnings } = await compileWorld(eldiaWorld);
for (const s of scenarios) {
  const endings = s.resolutions.map((r) => `${r.id}(${r.outcome})`).join(", ");
  console.log(`✓ ${s.id}@${s.version} "${s.title}" nodes=${s.nodes.length} triggers=${s.triggers.length} turns=${s.targetTurns}/${s.maxTurns} digest=${s.digest.slice(0, 12)}`);
  console.log(`    endings: ${endings}`);
}
for (const w of warnings) for (const i of w.issues) console.log(`  ⚠ ${w.scenario} ${i.path}: ${i.message}`);
const reach = factReachability(eldiaWorld, scenarios);
for (const c of reach.deadWorldFactConditions) console.log(`  ⚠ ${c.scenario}: worldFact ${c.fact} can never become canon (the branch is never taken)`);
for (const v of reach.deadVariants) console.log(`  ⚠ ${v.owner}: variant for ${v.fact}, which can never become canon (the text never shows)`);
console.log(`${scenarios.length} scenario(s) compiled.`);
if (reach.deadScenarios.length) {
  console.error(`✗ scenario(s) that can never start (no ending of any startable scenario sets their required facts): ${reach.deadScenarios.join(", ")}`);
  process.exit(1);
}
