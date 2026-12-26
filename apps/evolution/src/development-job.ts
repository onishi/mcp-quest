import { revisionTaskSchema } from "../../../scripts/scenario-revision-task.js";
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
  if (state.validation?.ok) return;
  const original = await source();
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
      if (!result.ok) throw new Error(result.detail === "timeout" ? "time_limit" : result.reason);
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
