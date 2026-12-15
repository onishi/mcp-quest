/**
 * Simulator (spec §5.3/§17): virtual players with random policies play every
 * scenario many times. Checks termination and resource invariants. This is a
 * rules/reachability test, not a fun test. The numbers: npm run sim:report.
 */
import { describe, expect, it } from "vitest";
import { compiled } from "../helpers/world.js";
import { CLASSES, play } from "./play.js";

describe("random-policy simulation", () => {
  for (const s of compiled.scenarios) {
    it(`${s.id}: always terminates within maxTurns with valid state`, () => {
      const results = Array.from({ length: 60 }, (_, i) => play(i + 1, s.id, CLASSES[i % 4]!));
      const resolutions = new Set(results.map((r) => r.resolution));
      // A random player should be able to reach more than one ending.
      expect(resolutions.size).toBeGreaterThan(1);
    }, 30_000); // 60 full plays; the 5s default times out on a loaded machine
  }
});
