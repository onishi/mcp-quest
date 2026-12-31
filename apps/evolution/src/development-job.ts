import { revisionTaskSchema } from "../../../scripts/scenario-revision-task.js";
import { reasonCode } from "./development-runs.js";
import { generate, type DevelopmentUsage, type GatewayConfig, type LedgerApi } from "./gateway.js";
import type { z } from "zod";

export type RevisionTask = z.infer<typeof revisionTaskSchema>;
export type Validation =
  | { ok: true; report: { candidate: string; checks: string[] }; bundle: string }
  | { ok: false; failure: { error: string; checks: string[]; failed?: string } };

export interface DevelopmentCheckpoint {
  task: RevisionTask;
  attempts: string[];
  validation?: Validation;
  measurements?: DevelopmentUsage[];
  reason: string;
  next: string;
  /** The daily run that last used this checkpoint (7-3). */
  runId?: string;
  /** SHA-256 of the scenario the saved responses were written for. */
  sourceDigest?: string;
}

/** Stops that a later world day can continue by itself. Every other reason would repeat or needs a decision. */
const resumable = ["budget", "call_limit", "cost_limit", "time_limit", "response_missing", "container_stopped", "disabled"];

export function nextStep(reason: string) {
  const code = reasonCode(reason);
  if (resumable.includes(code)) return "resume";
  return code === "base_changed" || code === "read_base_failed" ? "review_base" : "review_saved_work";
}

async function digest(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function reviseScenario(options: {
  task: RevisionTask;
  state: DevelopmentCheckpoint;
  source: () => Promise<string>;
  validate: (response: string) => Promise<Validation>;
  save: (state: DevelopmentCheckpoint) => Promise<void>;
  runId: string;
  deadline: number;
  tokens: number;
  ledger: LedgerApi;
  transport?: typeof fetch;
  liveGateway?: GatewayConfig;
  checkScope?: (original: string, candidate: string) => Validation | undefined;
}) {
  const { task, state, source, validate, save, runId, deadline, tokens, ledger, transport } = options;
  if (!transport && !options.liveGateway) throw new Error("disabled");
  const rebased = state.task.baseCommit !== task.baseCommit;
  if (state.validation?.ok && !rebased) return;
  const original = await source();
  const sourceDigest = await digest(original);
  // Saved responses apply only to the scenario they were written for. Without a digest, a new base cannot be compared.
  if (state.attempts.length > 0 && (state.sourceDigest ? state.sourceDigest !== sourceDigest : rebased)) throw new Error("base_changed");
  state.sourceDigest = sourceDigest;
  // The target is identical on the new base: keep the responses and validate them again there.
  if (rebased) state.validation = undefined;
  state.task = task;
  for (let index = 0; index < 2; index++) {
    if (Date.now() >= deadline) throw new Error("time_limit");
    let response = state.attempts[index];
    if (response === undefined) {
      const prompt = JSON.stringify({
        task, original, instruction: "Return only the complete revised scenario JSON. Increase version by exactly one.",
        dsl: options.checkScope ? "Append one trigger named t_client_after_wolves. Use action talk, target client, nodes [obstacle], once true, and a short Japanese text. Copy the destination exit requires predicate into when (way_clear OR both wolves defeated). Omit effects, checks and all other trigger properties. Preserve all original fields except version and the appended trigger." : undefined,
        previous: state.validation?.ok === false ? state.attempts[index - 1] : undefined,
        validation: state.validation?.ok === false ? state.validation.failure : undefined,
      });
      const result = await generate(
        options.liveGateway ?? { apiKey: "fixture", model: "fixture", dailyTokenBudget: tokens },
        ledger,
        { runId, step: `revision-${index + 1}`, prompt, maxOutputTokens: options.liveGateway ? 32_000 : 40_000, json: true, developmentDeadline: deadline,
          onDevelopmentUsage: options.liveGateway ? (usage) => (state.measurements ??= []).push(usage) : undefined },
        transport,
      );
      // Usage beyond the reservation loses the response: unlike an exhausted budget, another day cannot help.
      if (!result.ok) throw new Error(result.detail === "timeout" ? "time_limit" : result.detail === "usage exceeded reservation" ? "error" : result.reason);
      response = result.text;
      if (new TextEncoder().encode(response).length > 256_000) throw new Error("response_too_large");
      state.attempts[index] = response;
      await save(state);
    }

    // A resumed repair can skip re-validating the first response.
    if (index === 0 && state.validation?.ok === false) continue;
    state.validation = options.checkScope?.(original, response) ?? await validate(response);
    await save(state);
    if (state.validation.ok) return;
  }
  throw new Error("validation_failed");
}
