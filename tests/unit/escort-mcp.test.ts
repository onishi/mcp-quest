import { expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../../apps/game/src/mcp.js";
import type { Env } from "../../apps/game/src/env.js";
import { makeKernel, newPlayer, rid } from "../helpers/world.js";
import herbs from "../../world/scenarios/escort_herbs.json" with { type: "json" };
// OAuth runs on Workers. This test starts at the authenticated MCP boundary.
vi.mock("@cloudflare/workers-oauth-provider", () => ({}));
vi.mock("../../apps/game/src/auth.js", () => ({ GAME_SCOPES: [] }));

it("serves the new encounter through MCP after withdrawing, without counting retries", async () => {
  let now = new Date("2026-12-07T00:00:00Z");
  const { kernel } = makeKernel({ now: () => now });
  const accountId = newPlayer(kernel);
  const stub = {
    tool: async (id: string, name: string, args: unknown) => ({ ok: true, result: kernel.call(id, name, args) }),
  };
  const env = { WORLD: { idFromName: () => "dev", get: () => stub } } as unknown as Env;
  const server = buildServer(env, { accountId });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    return result.structuredContent as Record<string, any>;
  }
  try {
    const { character } = await call("create_character", { name: "アリア", class: "warrior", race: "human", request_id: rid() });
    const { character_id } = character;
    await call("get_adventures", { character_id });
    const job = { character_id, adventure_id: herbs.id, request_id: rid() };
    const first = await call("start_adventure", job);
    expect(first.hook).toBe(herbs.hook);
    expect((await call("start_adventure", job)).episode_id).toBe(first.episode_id);
    await call("act", { episode_id: first.episode_id, expected_turn: 0, action_id: "withdraw", request_id: rid() });
    now = new Date(now.getTime() + 86400000);
    const second = await call("start_adventure", { ...job, request_id: rid() });
    expect(second.hook).toContain("前にも");
    const { episode_id } = second;
    let turn = 0;
    async function act(action_id: string, parameters: Record<string, string>) {
      const result = await call("act", { episode_id, expected_turn: turn, action_id, parameters, request_id: rid() });
      turn = result.turn;
      return result;
    }
    await act("move", { to: "road" });
    await act("move", { to: "obstacle" });
    expect(JSON.stringify(await call("get_actions", { episode_id }))).toContain("logger");
    await act("talk", { target_id: "logger" });
    expect((await call("observe", { episode_id })).known_clues).toContainEqual(expect.objectContaining({ id: "c_lever" }));
  } finally {
    await client.close();
    await server.close();
  }
});
