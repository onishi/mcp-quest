import { isDeepStrictEqual } from "node:util";
import type { Validation } from "./development-job.js";

export function escortScope(original: string, response: string): Validation | undefined {
  const failure: Validation = {
    ok: false,
    failure: { error: "Expected only one post-wolf conversation and a version increment.", checks: [], failed: "escort_scope" },
  };
  try {
    const base = JSON.parse(original);
    const candidate = JSON.parse(response);
    const added = candidate.triggers?.at(-1);
    const when = base.nodes.find((node: { id: string }) => node.id === "obstacle").exits
      .find((exit: { to: string }) => exit.to === "destination").requires;
    if (typeof added?.text === "string" && added.text.trim() && added.text.length <= 250 &&
        isDeepStrictEqual(candidate, {
          ...base,
          version: base.version + 1,
          triggers: [...base.triggers, {
            id: "t_client_after_wolves", action: "talk", target: "client",
            nodes: ["obstacle"], once: true, when, text: added.text,
          }],
        })) return;
  } catch {
    // Invalid JSON or malformed trigger structure.
  }
  return failure;
}
