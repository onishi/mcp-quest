/**
 * The newspaper editor (phase 3, 3-6). Turns the day's fixed-form world
 * report into a short newspaper text through the budgeted Gemini gateway.
 * Input is the report only: fact texts from the world definition, never
 * player text, names or secrets (the World DO never hands those to
 * evolution). The game's Kernel checks the draft again and falls back to the
 * fixed form if it fails, so nothing here is trusted as is.
 */
import { generate, type GatewayConfig, type LedgerApi } from "./gateway.js";

export interface ReportForNews {
  world_day: string;
  quiet: boolean;
  items: Array<{ text: string; replaced: string[] }>;
}

export interface NewsDraft {
  text?: string | null;
  model?: string;
  used_tokens?: number;
  reason?: string;
}

export const NEWS_MAX_OUTPUT_TOKENS = 1500;

export function newsPrompt(worldName: string, report: ReportForNews): string {
  const facts = report.items.map((i) => `- ${i.text}${i.replaced.length ? `（以前は「${i.replaced.join("」「")}」）` : ""}`).join("\n");
  return [
    `あなたはファンタジー世界「${worldName}」の小さな新聞の編集者です。次の「今日確定した出来事」だけをもとに、その日の新聞記事を日本語で書いてください。`,
    "",
    "守ること:",
    "- 書いてある出来事だけを使う。新しい出来事、人物、地名、数字、原因、会話を作らない。",
    "- 誰がしたかは書かない（冒険者の名前は伏せる。必要なら「ある冒険者」）。",
    "- 1行目に短い見出し、2行目から本文。全体で400字以内。",
    "- 地の文だけ。記号での装飾、URL、箇条書きは使わない。",
    "",
    "今日確定した出来事:",
    facts,
  ].join("\n");
}

/**
 * Draft the newspaper of one day. The LLM is used only for the latest day of
 * a run (catch-up days and quiet days get the fixed form without spending).
 */
export async function draftNews(
  cfg: GatewayConfig,
  ledger: LedgerApi,
  worldId: string,
  worldName: string,
  report: ReportForNews,
  latest: boolean,
  fetchFn?: typeof fetch,
): Promise<NewsDraft> {
  if (report.quiet) return { reason: "quiet day" };
  if (!latest) return { reason: "catch-up day" };
  const r = await generate(
    cfg,
    ledger,
    { runId: `${worldId}:${report.world_day}:news`, step: "edit", prompt: newsPrompt(worldName, report), maxOutputTokens: NEWS_MAX_OUTPUT_TOKENS },
    fetchFn,
  );
  if (!r.ok) return { reason: `llm ${r.reason}${r.detail ? ` (${r.detail})` : ""}`, model: cfg.model };
  return { text: r.text, model: cfg.model, used_tokens: r.usedTokens };
}
