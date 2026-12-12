import { eldiaWorld } from "@mcp-quest/world";
import { describe, expect, it } from "vitest";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const SECRET_STRINGS = [
  ...eldiaWorld.npcs.flatMap((n) => [...n.secrets, ...n.goals, ...n.fears]),
  ...eldiaWorld.facts.filter((f) => f.visibility === "secret").map((f) => f.text),
].filter((s) => s.length >= 6); // very short words (e.g. 盗賊) collide with public vocabulary

describe("player responses never leak server-only data", () => {
  it("resume/observe/actions/adventures/character contain no NPC secrets or unrevealed secret facts", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    const outputs: unknown[] = [];
    outputs.push(kernel.call(acc, "resume_game", { character_id: chr }));
    outputs.push(kernel.call(acc, "get_adventures", { character_id: chr }));
    const ep = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "goblin_village", request_id: rid() }) as any;
    outputs.push(ep);
    outputs.push(kernel.call(acc, "observe", { episode_id: ep.episode_id }));
    outputs.push(kernel.call(acc, "get_actions", { episode_id: ep.episode_id }));
    outputs.push(kernel.call(acc, "inspect", { episode_id: ep.episode_id, target_id: "marta" }));
    outputs.push(kernel.call(acc, "get_character", { character_id: chr }));
    outputs.push(kernel.call(acc, "get_rules", {}));
    for (let i = 0; i < 4; i++) {
      const obs = kernel.call(acc, "observe", { episode_id: ep.episode_id }) as any;
      outputs.push(kernel.call(acc, "act", { episode_id: ep.episode_id, action_id: "talk", parameters: { target_id: "marta", topic: "噂話" }, expected_turn: obs.turn, request_id: rid() }));
    }
    const text = JSON.stringify(outputs);
    for (const secret of SECRET_STRINGS) expect(text, `leaked: ${secret}`).not.toContain(secret);
    // Internal fields of the scenario (seed, triggers, resolutions) are never returned.
    expect(text).not.toContain("rng_seed");
    expect(text).not.toContain("onSuccess");
    expect(text).not.toContain("r_victory");
  });

  it("the public snapshot is an overview plus the canon texts of finished daily reports: no day, region, history or player", () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const acc = newPlayer(kernel, "公開されない名前");
    const chr = newCharacter(kernel, acc);
    // A finished adventure on the same day, for the anonymous adventure log (3-4).
    const v = kernel.sql.all<any>("SELECT version, digest FROM scenarios WHERE id = 'missing_herbalist' ORDER BY version DESC")[0];
    kernel.sql.run(
      `INSERT INTO episodes (episode_id, character_id, account_id, scenario_id, scenario_version, scenario_digest, status, phase, turn, state, rng_seed, rule_versions, outcome, resolution_id, summary, started_at, updated_at, completed_at)
       VALUES ('ep_leak', ?, ?, 'missing_herbalist', ?, ?, 'completed', 'epilogue', 5, '{}', 'seed-xyz', '{}', 'success', 'r_rescued_herbs', 'アリアの冒険の要約', ?, ?, ?)`,
      chr, acc, v.version, v.digest, now.toISOString(), now.toISOString(), now.toISOString(),
    );
    const establish = (id: string, visibility: string, extra = "") =>
      kernel.sql.run(
        `INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at${extra ? ", superseded_by" : ""}) VALUES (?, ?, ?, ?, ?${extra ? ", ?" : ""})`,
        id,
        eldiaWorld.facts.find((f) => f.id === id)!.text,
        extra ? "superseded" : "established",
        visibility,
        now.toISOString(),
        ...(extra ? [extra] : []),
      );
    establish("fact_highway_bandits_driven", "public");
    establish("fact_highway_bandits", "public", "fact_highway_bandits_driven");
    establish("fact_ulrich_paid_bandits", "secret");
    // Before the daily report, nothing is public yet.
    expect(kernel.publicSnapshot().events).toEqual([]);
    now = new Date("2026-12-11T03:00:00Z");
    kernel.dailySnapshot("2026-12-10");
    kernel.dailyReport("2026-12-10");
    kernel.dailyAdventures("2026-12-10");
    const snap = kernel.publicSnapshot();
    // The adventure log is kept for the operator console only (human decision 2026-12-12).
    expect(Object.keys(snap).sort()).toEqual(["events", "stats", "world"]);
    expect(JSON.stringify(snap)).not.toContain("ある冒険者が");
    expect(snap.events).toEqual([eldiaWorld.facts.find((f) => f.id === "fact_highway_bandits_driven")!.text]);
    const text = JSON.stringify(snap);
    for (const secret of SECRET_STRINGS) expect(text).not.toContain(secret);
    // Only the current texts: not what they replaced, not the day they happened, no ids.
    expect(text).not.toContain(eldiaWorld.facts.find((f) => f.id === "fact_highway_bandits")!.text);
    expect(text).not.toContain("以前は");
    expect(text).not.toContain("2026-12-10");
    expect(text).not.toContain("fact_");
    expect(text).not.toContain("公開されない名前");
    expect(text).not.toContain("アリア");
    expect(text).not.toContain(acc);
    expect(text).not.toContain(chr);
    expect(text).not.toContain("要約");
    expect(text).not.toContain("seed-xyz");
    expect(text).not.toContain("ep_leak");
  });

  it("the operator console snapshot never includes rng seeds, episode state or identities", () => {
    const { kernel, sql } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "goblin_village", request_id: rid() });
    const snap = kernel.consoleSnapshot();
    const text = JSON.stringify(snap);
    expect(text).not.toContain("rng_seed");
    expect(text).not.toContain('"state"');
    expect(text).not.toContain("subject");
    expect(snap.episodes[0]).toMatchObject({ account_id: acc, character_name: "アリア", status: "active" });
    expect(snap.stats).toMatchObject({ accounts: 1, characters: 1, episodes_in_progress: 1, episodes_today: 1 });
    expect(snap.events.some((e) => e.type === "episode.started" && e.character_name === "アリア")).toBe(true);
    // the console lists every established fact, whatever its visibility
    expect(snap.facts.map((f) => f.id).sort()).toEqual(sql.all<{ id: string }>("SELECT id FROM facts").map((f) => f.id).sort());
  });

  it("tool input cannot carry an account id (identity comes from auth only)", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    expect(() => kernel.call(acc, "get_my_account", { account_id: "acc_other" })).toThrow();
  });
});
