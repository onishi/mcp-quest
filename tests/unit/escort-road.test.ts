import { expect, it } from "vitest";
import { Kernel, catalogOf } from "@mcp-quest/kernel";
import { compileScenario } from "@mcp-quest/scenario-dsl";
import { eldiaWorld as world } from "@mcp-quest/world";
import herbs from "../../world/scenarios/escort_herbs.json" with { type: "json" };
import { compiled, makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";
import { memorySql } from "../helpers/sqlite.js";

const road = herbs.nodes.find(n => n.id === "road")!;
const descriptions = [road.description, ...road.descriptionVariants!];

function journey(kernel: Kernel, acc: string, character_id: string, seed: string, index: number, skill: string, upgrade?: () => Kernel) {
  const start = kernel.call(acc, "start_adventure", { character_id, adventure_id: herbs.id, request_id: rid() }) as any;
  const episode_id = start.episode_id;
  let turn = start.turn;
  function go(action_id: string, parameters: Record<string, string>) {
    const r = kernel.call(acc, "act", { episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  }
  for (const text of descriptions) expect(JSON.stringify(start)).not.toContain(text);
  const arrival = go("move", { to: "road" });
  expect(arrival.scene.description).toBe(descriptions[index]);
  kernel.call(acc, "pause_adventure", { episode_id, request_id: rid() });
  if (upgrade) kernel = upgrade();
  const resume = kernel.call(acc, "resume_game", { character_id }) as any;
  const observe = kernel.call(acc, "observe", { episode_id }) as any;
  for (const view of [arrival, resume.active_episode, observe]) {
    expect(view.scene.description).toBe(descriptions[index]);
    expect(JSON.stringify(view)).not.toContain(seed);
    for (const text of descriptions.filter(t => t !== descriptions[index])) expect(JSON.stringify(view)).not.toContain(text);
  }
  expect(go("investigate", { target_id: "sign" }).scene.description).toBe(descriptions[index]);
  go("move", { to: "obstacle" });
  if (skill === "fight") {
    let r = go("interact", { target_id: "threat", option_id: "fight" });
    while (!r.progress.episode_complete && r.combat.active && turn < herbs.maxTurns) r = go("attack", { target_id: r.combat.enemies[0].id });
  } else {
    go("attempt", { target_id: "threat", intent: skill === "stealth" ? "旧道を回る" : skill === "insight" ? "餌で気をそらす" : "声で威圧する", skill });
  }
  go("move", { to: "destination" });
  expect(go("talk", { target_id: "client" }).conclusion).toMatchObject({
    title: "無事に到着", rewards: { xp: 25, gold: 15 }, world_changes: [],
  });
}

it.each(["intimidation", "insight", "stealth"])("keeps road text stable through pause and replay via %s", skill => {
  let now = new Date("2026-12-07T00:00:00Z");
  let seed = "";
  const { kernel } = makeKernel({ now: () => now, seed: () => seed });
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc);
  const facts = kernel.consoleSnapshot().facts;
  for (const [index, n] of [12, 5, 2].entries()) {
    seed = "roadseed" + n;
    now = new Date(now.getTime() + 86400000);
    journey(kernel, acc, chr, seed, index, skill);
    expect(kernel.consoleSnapshot().facts).toEqual(facts);
  }
});

it.each([[0, 12], [1, 45], [2, 6]] as const)("can fight through road variant %i", (index, n) => {
  const seed = "roadseed" + n;
  const { kernel } = makeKernel({ seed: () => seed });
  const acc = newPlayer(kernel);
  journey(kernel, acc, newCharacter(kernel, acc), seed, index, "fight");
});

it("resumes a v2 job from the saved script after v3 is registered", async () => {
  const old = structuredClone(herbs);
  old.version = 2;
  delete old.nodes.find(n => n.id === "road")!.descriptionVariants;
  const result = await compileScenario(old, catalogOf(world));
  if (!result.ok) throw new Error("invalid v2");
  const sql = memorySql();
  const kernel = new Kernel({ sql, world, scenarios: [result.scenario], seed: () => "roadseed5" });
  kernel.init();
  const acc = newPlayer(kernel);
  journey(kernel, acc, newCharacter(kernel, acc), "roadseed5", 0, "stealth", () => {
    const next = new Kernel({ sql, world, scenarios: compiled.scenarios });
    next.init();
    return next;
  });
});
