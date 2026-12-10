import { describe, expect, it } from "vitest";
import { makeKernel, newPlayer, rid } from "../helpers/world.js";

/** One account with a named character; episodes are written directly as finished on 2026-12-10. */
function world() {
  let now = new Date("2026-12-10T03:00:00Z");
  const { kernel } = makeKernel({ now: () => now });
  const acc = newPlayer(kernel, "ひみつの表示名");
  const cid = (kernel.call(acc, "create_character", { name: "ゼファリオン", race: "human", class: "warrior", request_id: rid() }) as any).character.character_id as string;
  let n = 0;
  const finish = (scenario: string, resolution: string, outcome: string, at = "2026-12-10T05:00:00Z") => {
    const v = kernel.sql.all<any>("SELECT version, digest FROM scenarios WHERE id = ? ORDER BY version DESC", scenario)[0];
    kernel.sql.run(
      `INSERT INTO episodes (episode_id, character_id, account_id, scenario_id, scenario_version, scenario_digest, status, phase, turn, state, rng_seed, rule_versions, outcome, resolution_id, summary, started_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, 'completed', 'epilogue', 5, '{}', 'seed', '{}', ?, ?, 'ゼファリオンの冒険の要約', ?, ?, ?)`,
      `ep_t${++n}`, cid, acc, scenario, v.version, v.digest, outcome, resolution, at, at, at,
    );
  };
  return { kernel, finish, setNow: (d: Date) => (now = d) };
}

describe("anonymous adventure log (phase 3, 3-4)", () => {
  it("logs each finished adventure of the day as 'ある冒険者', with no names, epilogues, withdrawals or jobs", () => {
    const { kernel, finish, setNow } = world();
    finish("missing_herbalist", "r_rescued_herbs", "success");
    finish("missing_herbalist", "r_withdraw", "withdrawn");
    finish("weide_job_courier", "r_on_time", "success");
    finish("missing_herbalist", "r_rescued", "success", "2026-12-10T20:00:00Z"); // next world day (05:00 JST 12-11)
    expect(() => kernel.dailyAdventures("2026-12-10")).toThrow(); // today is not finished
    setNow(new Date("2026-12-11T03:00:00Z"));
    const r = kernel.dailyAdventures("2026-12-10") as any;
    expect(r.lines).toEqual([expect.stringMatching(/^ある冒険者が「.+」に挑み、「月光草と少年」で決着した（.+）。$/)]);
    const all = JSON.stringify(r);
    for (const x of ["ゼファリオン", "ひみつの表示名", "エレナ", "要約", "ep_t", "acc_"]) expect(all).not.toContain(x);
    expect(kernel.dailyAdventures("2026-12-10")).toMatchObject({ replayed: true, lines: r.lines });
    expect(kernel.publicSnapshot().adventures).toEqual(r.lines);
  });

  it("the public list is newest first and capped at 10", () => {
    const { kernel, finish, setNow } = world();
    for (let i = 0; i < 12; i++) finish("missing_herbalist", i % 2 ? "r_rescued" : "r_rescued_herbs", "success", `2026-12-10T0${(i % 9) + 1}:00:00Z`);
    finish("missing_herbalist", "r_rescued", "success", "2026-12-11T05:00:00Z");
    setNow(new Date("2026-12-12T03:00:00Z"));
    kernel.dailyAdventures("2026-12-10");
    kernel.dailyAdventures("2026-12-11");
    const pub = kernel.publicSnapshot().adventures as string[];
    expect(pub).toHaveLength(10);
    expect(pub[0]).toContain("森からの帰還"); // the 12-11 one comes first
  });
});
