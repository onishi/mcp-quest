/**
 * The weekly ensemble story (phase 4, 4-6; spec §9 群像小説). On Sundays,
 * one short serial episode that ties the week's adventures together, written
 * from the week's public canon and the anonymous adventure log only (no
 * players, no secrets: the game never hands those over). The game's Kernel
 * checks it with the newspaper's rules and keeps it for the operator console;
 * nothing is published until a human decides to.
 */
import { generate, type GatewayConfig, type LedgerApi } from "./gateway.js";
import type { NewsDraft } from "./news.js";

export interface EnsembleSource {
  world_id: string;
  world_name: string;
  world_day: string;
  due: boolean;
  quiet: boolean;
  week_from: string;
  week_to: string;
  items: Array<{ day: string; text: string; replaced: string[] }>;
  lines: Array<{ day: string; text: string }>;
}

export const ENSEMBLE_MAX_OUTPUT_TOKENS = 3000;

export function ensemblePrompt(src: EnsembleSource): string {
  const canon = src.items.map((i) => `- ${i.day} ${i.text}${i.replaced.length ? `（以前は「${i.replaced.join("」「")}」）` : ""}`).join("\n") || "（なし）";
  const log = src.lines.map((l) => `- ${l.day} ${l.text}`).join("\n") || "（なし）";
  return [
    `あなたはファンタジー世界「${src.world_name}」の年代記作家です。${src.week_from}から${src.week_to}までの一週間に起きたことをもとに、週に一度の連載「群像劇」の一話を日本語で書いてください。`,
    "",
    "守ること:",
    "- 下に書いてある出来事と冒険だけを使う。新しい出来事、人物、地名、数字を作らない。",
    "- 別々の冒険のあいだの因果やつながり（ある結末が別の場所の誰かに届く、など）を、書いてある範囲で描く。つながりがなければ、同じ週を生きた別々の人々として並べる。",
    "- 冒険者は名前を出さず「ある冒険者」「旅の者」などと書く。",
    "- 1行目に題名、2行目から本文。全体で1200字以内。地の文だけ。記号での装飾、URL、箇条書き、見出しは使わない。",
    "",
    "今週確定した出来事（世界の正史）:",
    canon,
    "",
    "今週の冒険録:",
    log,
  ].join("\n");
}

/** Write the week's story; only on Sundays, for the newest day of a run, and not for a quiet week. */
export async function draftEnsemble(cfg: GatewayConfig, ledger: LedgerApi, src: EnsembleSource, latest: boolean, fetchFn?: typeof fetch): Promise<NewsDraft> {
  if (!src.due) return { reason: "not due" };
  if (src.quiet) return { reason: "quiet week" };
  if (!latest) return { reason: "catch-up day" };
  const r = await generate(
    cfg,
    ledger,
    { runId: `${src.world_id}:${src.world_day}:ensemble`, step: "write", prompt: ensemblePrompt(src), maxOutputTokens: ENSEMBLE_MAX_OUTPUT_TOKENS },
    fetchFn,
  );
  if (!r.ok) return { reason: `llm ${r.reason}${r.detail ? ` (${r.detail})` : ""}`, model: cfg.model };
  return { text: r.text, model: cfg.model, used_tokens: r.usedTokens };
}
