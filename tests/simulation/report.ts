/**
 * Reference numbers from random-policy play (design §4 C2), not a test:
 *   npm run sim:report [-- runs]
 *
 * A random player is much worse than a person, so read these as a floor and as
 * a way to spot outliers between scenarios, not as the expected play length.
 * - story: turns that count toward the story budget (free actions excluded)
 * - authored: ended by one of the scenario's own resolutions (not withdraw / timeout / down / lost dependency)
 * - in target: authored ending within targetTurns story turns
 */
import { compiled } from "../helpers/world.js";
import { CLASSES, FALLBACK_RESOLUTIONS, play } from "./play.js";

const runs = Number(process.argv[2] ?? 200);
const pct = (n: number) => `${Math.round((n / runs) * 100)}%`.padStart(4);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

console.log(`random policy, ${runs} runs per scenario\n`);
console.log("scenario            target/max  median story  authored  in target  timeout  down  top endings");
for (const s of compiled.scenarios) {
  const results = Array.from({ length: runs }, (_, i) => play(i + 1, s.id, CLASSES[i % 4]!));
  const authored = results.filter((r) => !FALLBACK_RESOLUTIONS.has(r.resolutionId));
  const inTarget = authored.filter((r) => r.storyTurns <= s.targetTurns);
  const count = (id: string) => results.filter((r) => r.resolutionId === id).length;
  const endings = new Map<string, number>();
  for (const r of authored) endings.set(r.resolutionId, (endings.get(r.resolutionId) ?? 0) + 1);
  const top = [...endings].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, n]) => `${id} ${pct(n).trim()}`).join(", ");
  console.log(
    `${s.id.padEnd(19)} ${`${s.targetTurns}/${s.maxTurns}`.padStart(10)}  ${String(median(results.map((r) => r.storyTurns))).padStart(12)}  ${pct(authored.length).padStart(8)}  ${pct(inTarget.length).padStart(9)}  ${pct(count("r_timeout")).padStart(7)}  ${pct(count("r_down")).padStart(4)}  ${top}`,
  );
}
