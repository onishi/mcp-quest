import { expect, it } from "vitest";
import { escortScope } from "../../apps/evolution/src/escort-trial.js";
import adopted from "../../world/scenarios/escort_herbs.json";

// Recreate the pre-adoption fixture, not a second trigger with the same ID.
const base = { ...adopted, version: adopted.version - 1,
  triggers: adopted.triggers.filter((trigger) => trigger.id !== "t_client_after_wolves"),
};

it("allows only the once-only conversation gated by the existing exit condition", () => {
  const original = JSON.stringify(base);
  const exit = base.nodes.find((node) => node.id === "obstacle")!.exits[0]!;
  const when = "requires" in exit ? exit.requires : undefined;
  const trigger = {
    id: "t_client_after_wolves", nodes: ["obstacle"], target: "client",
    action: "talk", once: true, when, text: "「助かりました。峠まで、あと少しです」",
  };
  const candidate = { ...base, version: base.version + 1, triggers: [...base.triggers, trigger] };
  expect(escortScope(original, JSON.stringify(adopted))).toBeUndefined();
  expect(escortScope(original, JSON.stringify(candidate))).toBeUndefined();
  for (const change of [
    { version: base.version + 2 },
    { clocks: [] },
    { triggers: [...base.triggers, { ...trigger, when: { flag: "way_clear" } }] },
    { triggers: [...base.triggers, { ...trigger, effects: [{ op: "set_flag", id: "arrived" }] }] },
  ]) {
    expect(escortScope(original, JSON.stringify({ ...candidate, ...change }))?.ok).toBe(false);
  }
});
