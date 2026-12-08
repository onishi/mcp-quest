import { describe, expect, it } from "vitest";
import type { Kernel } from "@mcp-quest/kernel";
import { makeKernel, newPlayer, rid } from "../helpers/world.js";

function expectError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (e: any) {
    expect(e.code).toBe(code);
    return e;
  }
  throw new Error(`expected ${code}`);
}

const create = (kernel: Kernel, acc: string, name: string) =>
  (kernel.call(acc, "create_character", { name, race: "human", class: "warrior", request_id: rid() }) as any).character.character_id as string;
const start = (kernel: Kernel, acc: string, chr: string, adventure_id = "goblin_village") =>
  kernel.call(acc, "start_adventure", { character_id: chr, adventure_id, request_id: rid() }) as any;
const withdraw = (kernel: Kernel, acc: string, ep: any) =>
  kernel.call(acc, "act", { episode_id: ep.episode_id, action_id: "withdraw", parameters: {}, expected_turn: ep.turn, request_id: rid() });
const adventure = (kernel: Kernel, acc: string, chr: string, id: string) =>
  ((kernel.call(acc, "get_adventures", { character_id: chr }) as any).adventures as any[]).find((a) => a.adventure_id === id);

describe("second character (2-11)", () => {
  it("allows a second character only after one finished adventure, and at most two", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const a = create(kernel, acc, "アリア");
    expect(expectError(() => create(kernel, acc, "ボルド"), "CONFLICT").message).toContain("冒険を1つ終えてから");
    const ep = start(kernel, acc, a);
    // A paused or active adventure is not a finished one.
    expectError(() => create(kernel, acc, "ボルド"), "CONFLICT");
    withdraw(kernel, acc, ep);
    const b = create(kernel, acc, "ボルド");
    expect(b).not.toBe(a);
    expect(expectError(() => create(kernel, acc, "カイ"), "CONFLICT").message).toContain("2人まで");
    const list = (kernel.call(acc, "list_characters", {}) as any).characters.map((c: any) => c.name);
    expect(list).toEqual(["アリア", "ボルド"]);
    // The other account is unaffected.
    const other = newPlayer(kernel);
    create(kernel, other, "他人");
  });

  it("shares one open adventure and the credits across the account", () => {
    let now = new Date("2026-12-08T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const acc = newPlayer(kernel);
    const a = create(kernel, acc, "アリア");
    withdraw(kernel, acc, start(kernel, acc, a));
    const b = create(kernel, acc, "ボルド");
    // The one credit of the day went to アリア.
    expectError(() => start(kernel, acc, b), "NO_ADVENTURE_CREDIT");
    now = new Date("2026-12-09T03:00:00Z");
    const epA = start(kernel, acc, a, "glowing_well");
    kernel.call(acc, "pause_adventure", { episode_id: epA.episode_id, request_id: rid() });
    const conflict = expectError(() => start(kernel, acc, b), "CONFLICT");
    expect(conflict.details.character_id).toBe(a);
    const advB = kernel.call(acc, "get_adventures", { character_id: b }) as any;
    expect(advB.active_character_id).toBe(a);
    expect(advB.next_step).toContain("アリア");
    // resume_game without arguments goes to the character with the open adventure.
    const r = kernel.call(acc, "resume_game", {}) as any;
    expect(r.character.character_id).toBe(a);
    expect(r.active_episode.episode_id).toBe(epA.episode_id);
    expect(r.other_characters).toEqual([{ character_id: b, name: "ボルド", level: 1 }]);
    // Switching explicitly shows ボルド with no adventure of their own.
    const rb = kernel.call(acc, "resume_game", { character_id: b }) as any;
    expect(rb.character.character_id).toBe(b);
    expect(rb.active_episode).toBeNull();
    expect(rb.other_characters.map((o: any) => o.character_id)).toEqual([a]);
  });

  it("resumes the character who played last, and lets the second one replay a finished scenario", () => {
    let now = new Date("2026-12-08T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const acc = newPlayer(kernel);
    const a = create(kernel, acc, "アリア");
    const epA = start(kernel, acc, a, "glowing_well");
    withdraw(kernel, acc, epA);
    // Stand-in for a won adventure: the endings themselves are covered by the scenario tests.
    kernel.sql.run("UPDATE episodes SET outcome = 'success' WHERE episode_id = ?", epA.episode_id);
    const b = create(kernel, acc, "ボルド");
    expect(adventure(kernel, acc, a, "glowing_well").available).toBe(false);
    expect(adventure(kernel, acc, b, "glowing_well").available).toBe(true);
    expect((kernel.call(acc, "resume_game", {}) as any).character.character_id).toBe(a);
    now = new Date("2026-12-09T03:00:00Z");
    withdraw(kernel, acc, start(kernel, acc, b, "glowing_well"));
    const r = kernel.call(acc, "resume_game", {}) as any;
    expect(r.character.character_id).toBe(b);
    expect(r.last_result.episode_id).not.toBe(epA.episode_id);
  });

  it("does not let one account resume or start with another account's character", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const other = newPlayer(kernel);
    const mine = create(kernel, acc, "アリア");
    expect(() => kernel.call(other, "resume_game", { character_id: mine })).toThrow();
    expect(() => start(kernel, other, mine)).toThrow();
  });
});
