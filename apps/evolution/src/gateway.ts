/**
 * The Evolution-only LLM gateway (phase 3, 3-5; spec §11.4, design §7-3).
 * Gemini API through fetch, behind the budget ledger. The only place in the
 * repository that may call an LLM; the game, kernel, DSL and world never do
 * (`npm run check:llm-free`).
 *
 * Disabled (no network at all) unless the API key, the model and a positive
 * daily token budget are all configured. Prompts, outputs and the key are
 * never logged; failures are reported by status code only.
 */
import type { TokenSplit } from "./development-budget.js";
import type { ReserveResult } from "./ledger.js";

export interface LedgerApi {
  reserve(runId: string, step: string, model: string, tokens: number, split?: TokenSplit): Promise<ReserveResult> | ReserveResult;
  settle(runId: string, step: string, used: number, status: "settled" | "failed", error?: string, split?: TokenSplit): Promise<void> | void;
}

export interface GatewayConfig {
  /** Worker Secret GEMINI_API_KEY (evolution only). */
  apiKey?: string;
  /** Var GEMINI_MODEL, e.g. a Gemini Flash model id. */
  model?: string;
  /** Var LLM_DAILY_TOKEN_BUDGET (input + output tokens per world day). 0 disables the gateway. */
  dailyTokenBudget: number;
}

export interface GenerateRequest {
  runId: string;
  /** Unique within the run; a step that already ran is not called again. */
  step: string;
  prompt: string;
  maxOutputTokens: number;
  /** Ask for a JSON response (4-5 scenario drafts). */
  json?: boolean;
  developmentDeadline?: number;
  onDevelopmentUsage?: (usage: DevelopmentUsage) => void;
}

export interface DevelopmentUsage {
  reserved: TokenSplit;
  inputTokens: number | null;
  outputTokens: number | null;
  thoughtTokens: number | null;
  reservedMs: number;
  elapsedMs: number;
}

export type GenerateResult =
  | { ok: true; text: string; usedTokens: number }
  | { ok: false; reason: "disabled" | "budget" | "call_limit" | "cost_limit" | "time_limit" | "done" | "error"; detail?: string };

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

export function gatewayEnabled(cfg: GatewayConfig): boolean {
  return !!cfg.apiKey && !!cfg.model && cfg.dailyTokenBudget > 0;
}

/** Conservative token estimate: one token per character of the prompt (Japanese runs close to that), plus the output cap. */
export function estimateTokens(prompt: string, maxOutputTokens: number): number {
  return prompt.length + maxOutputTokens;
}

export async function generate(cfg: GatewayConfig, ledger: LedgerApi, req: GenerateRequest, fetchFn: typeof fetch = fetch): Promise<GenerateResult> {
  if (!gatewayEnabled(cfg)) return { ok: false, reason: "disabled" };
  const model = cfg.model!;
  const development = req.developmentDeadline !== undefined;
  const split = development
    ? { input: new TextEncoder().encode(req.prompt).length + 256, output: req.maxOutputTokens }
    : undefined;
  const estimate = split ? split.input + split.output : estimateTokens(req.prompt, req.maxOutputTokens);
  const r = await ledger.reserve(req.runId, req.step, model, estimate, split);
  if (!r.ok) {
    if (r.reason === "budget") return { ok: false, reason: r.reason, detail: `remaining ${r.remaining}` };
    if (r.reason === "done") return { ok: false, reason: r.reason, detail: `already ${r.status}` };
    return r;
  }
  const started = Date.now();
  const timeout = development ? Math.min(540_000, req.developmentDeadline! - started) : 60_000;
  let measured: Omit<DevelopmentUsage, "reserved" | "reservedMs" | "elapsedMs"> | undefined;
  try {
    if (timeout <= 0) {
      await ledger.settle(req.runId, req.step, 0, "failed", "deadline", { input: 0, output: 0 });
      return { ok: false, reason: "time_limit" };
    }
    const res = await fetchFn(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": cfg.apiKey! },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: req.prompt }] }],
        generationConfig: { maxOutputTokens: req.maxOutputTokens, temperature: 0.7, ...(req.json ? { responseMimeType: "application/json" } : {}) },
      }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) {
      // A rejected request (4xx) is not billed; anything else may have been: count the reservation.
      await ledger.settle(req.runId, req.step, res.status < 500 ? 0 : estimate, "failed", `http ${res.status}`, split && (res.status < 500 ? { input: 0, output: 0 } : split));
      return { ok: false, reason: "error", detail: `http ${res.status}` };
    }
    const body = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
      usageMetadata?: { totalTokenCount?: number; promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
    };
    const usage = body.usageMetadata;
    let actual: TokenSplit | undefined;
    if (split) {
      const input = usage?.promptTokenCount;
      const output = (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0);
      if (input === undefined || !Number.isSafeInteger(input) || input < 0 ||
        !Number.isSafeInteger(output) || output < 0 || usage?.totalTokenCount !== input + output) {
        await ledger.settle(req.runId, req.step, estimate, "failed", "invalid development usage", split);
        return { ok: false, reason: "error", detail: "invalid development usage" };
      }
      actual = { input, output };
      measured = {
        inputTokens: input, outputTokens: usage?.candidatesTokenCount ?? 0,
        thoughtTokens: usage?.thoughtsTokenCount ?? 0,
      };
    }
    const used = actual ? actual.input + actual.output : usage?.totalTokenCount ?? estimate;
    if (actual && split && (actual.input > split.input || actual.output > split.output)) {
      await ledger.settle(req.runId, req.step, used, "failed", "usage exceeded reservation", actual);
      return { ok: false, reason: "budget", detail: "usage exceeded reservation" };
    }
    const text = (body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    if (!text) {
      await ledger.settle(req.runId, req.step, used, "failed", `empty (${body.candidates?.[0]?.finishReason ?? "no candidate"})`, actual);
      return { ok: false, reason: "error", detail: "empty response" };
    }
    await ledger.settle(req.runId, req.step, used, "settled", undefined, actual);
    return { ok: true, text, usedTokens: used };
  } catch (e) {
    const detail = (e as Error).name === "TimeoutError" ? "timeout" : "network";
    await ledger.settle(req.runId, req.step, estimate, "failed", detail, split);
    return { ok: false, reason: "error", detail };
  } finally {
    if (split) req.onDevelopmentUsage?.({
      reserved: split,
      reservedMs: Math.max(0, timeout),
      elapsedMs: Date.now() - started,
      ...(measured ?? { inputTokens: null, outputTokens: null, thoughtTokens: null }),
    });
  }
}
