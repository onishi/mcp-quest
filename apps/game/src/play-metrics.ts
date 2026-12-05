/**
 * Play metrics for the operator console (spec §17.2): how long adventures
 * take, how many actions players declare, how they end. Pure functions over
 * per-episode timelines from Kernel.consoleSnapshot().plays.
 *
 * Play time counts the gaps between consecutive recorded moments (adventure
 * start, each resolved action) that are shorter than IDLE_GAP_MS; longer gaps
 * are treated as breaks (a new session). Time spent before start_adventure
 * and after the last action is not recorded and therefore not counted.
 */
import type { PlayTimeline } from "./env.js";

export const IDLE_GAP_MS = 15 * 60 * 1000;
export const STALE_MS = 3 * 24 * 60 * 60 * 1000;
export const TARGET_MINUTES = [20, 30] as const;
export const TARGET_ACTIONS = [10, 15] as const;
/** Scorecard: judge a scenario only once it has this many completed plays. */
export const MIN_SAMPLE = 3;
/** Scorecard: flag a scenario when this share (%) of completed plays ended in withdrawal. */
export const WITHDRAWN_WARN = 30;
/** Scorecard: flag a scenario whose average rating is below this. */
export const RATING_WARN = 3.5;

export interface EpisodePlay {
  episode_id: string;
  scenario_id: string;
  scenario_version: number;
  status: string;
  outcome: string | null;
  account_name: string | null;
  character_name: string | null;
  rating: number | null;
  rating_comment: string | null;
  started_at: string;
  last_activity_at: string;
  actions: number;
  turns: number;
  play_minutes: number;
  elapsed_minutes: number;
  sessions: number;
  stale: boolean;
}

export interface PlaySummary {
  completed: number;
  in_progress: number;
  stale: number;
  median_play_minutes: number | null;
  median_actions: number | null;
  within_target_minutes: number | null;
  within_target_actions: number | null;
  outcomes: Record<string, number>;
  withdrawn_rate: number | null;
  rated: number;
  average_rating: number | null;
}

const ms = (iso: string) => Date.parse(iso);
const minutes = (n: number) => Math.round((n / 60000) * 10) / 10;

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const share = (n: number, d: number) => (d === 0 ? null : Math.round((n / d) * 1000) / 10);

export function episodePlay(t: PlayTimeline, now: number): EpisodePlay {
  const points = [t.started_at, ...t.action_times].map(ms).filter(Number.isFinite).sort((a, b) => a - b);
  let play = 0;
  let sessions = 1;
  for (let i = 1; i < points.length; i++) {
    const gap = points[i]! - points[i - 1]!;
    if (gap <= IDLE_GAP_MS) play += gap;
    else sessions++;
  }
  const last = points[points.length - 1] ?? ms(t.started_at);
  const end = t.completed_at ? Math.max(ms(t.completed_at), last) : last;
  return {
    episode_id: t.episode_id,
    scenario_id: t.scenario_id,
    scenario_version: t.scenario_version,
    status: t.status,
    outcome: t.outcome,
    account_name: t.account_name,
    character_name: t.character_name,
    rating: t.rating,
    rating_comment: t.rating_comment,
    started_at: t.started_at,
    last_activity_at: new Date(last).toISOString(),
    actions: t.action_times.length,
    turns: t.turn,
    play_minutes: minutes(play),
    elapsed_minutes: minutes(end - ms(t.started_at)),
    sessions,
    stale: t.status !== "completed" && now - last > STALE_MS,
  };
}

export function summarize(plays: EpisodePlay[]): PlaySummary {
  const done = plays.filter((p) => p.status === "completed");
  const open = plays.filter((p) => p.status !== "completed");
  const outcomes: Record<string, number> = {};
  for (const p of done) outcomes[p.outcome ?? "unknown"] = (outcomes[p.outcome ?? "unknown"] ?? 0) + 1;
  const rated = plays.filter((p) => typeof p.rating === "number");
  return {
    completed: done.length,
    in_progress: open.length,
    stale: open.filter((p) => p.stale).length,
    median_play_minutes: median(done.map((p) => p.play_minutes)),
    median_actions: median(done.map((p) => p.actions)),
    within_target_minutes: share(done.filter((p) => p.play_minutes >= TARGET_MINUTES[0] && p.play_minutes <= TARGET_MINUTES[1]).length, done.length),
    within_target_actions: share(done.filter((p) => p.actions >= TARGET_ACTIONS[0] && p.actions <= TARGET_ACTIONS[1]).length, done.length),
    outcomes,
    withdrawn_rate: share(outcomes.withdrawn ?? 0, done.length),
    rated: rated.length,
    average_rating: rated.length ? Math.round((rated.reduce((a, p) => a + (p.rating ?? 0), 0) / rated.length) * 10) / 10 : null,
  };
}

export type Verdict = { status: "sample" | "ok" | "check"; issues: string[] };

/**
 * Scenario scorecard (docs/phase2-design.md §4 C3): compare a scenario's
 * completed plays with the spec §17.2 targets. Rough guide for the operator,
 * not an automatic decision.
 */
export function verdict(m: PlaySummary): Verdict {
  if (m.completed < MIN_SAMPLE) return { status: "sample", issues: [] };
  const issues: string[] = [];
  const t = m.median_play_minutes;
  if (t !== null && t < TARGET_MINUTES[0]) issues.push(`短い（中央値 ${t} 分）`);
  if (t !== null && t > TARGET_MINUTES[1]) issues.push(`長い（中央値 ${t} 分）`);
  const a = m.median_actions;
  if (a !== null && a < TARGET_ACTIONS[0]) issues.push(`行動が少ない（中央値 ${a} 回）`);
  if (a !== null && a > TARGET_ACTIONS[1]) issues.push(`行動が多い（中央値 ${a} 回）`);
  if (m.withdrawn_rate !== null && m.withdrawn_rate >= WITHDRAWN_WARN) issues.push(`撤退が多い（${m.withdrawn_rate}%）`);
  if (m.average_rating !== null && m.average_rating < RATING_WARN) issues.push(`評価が低い（平均 ${m.average_rating}）`);
  return { status: issues.length ? "check" : "ok", issues };
}

export function playMetrics(timelines: PlayTimeline[], now = Date.now()) {
  const plays = timelines.map((t) => episodePlay(t, now));
  const scenarios = [...new Set(plays.map((p) => p.scenario_id))].sort().map((id) => {
    const mine = plays.filter((p) => p.scenario_id === id);
    const summary = summarize(mine);
    return {
      scenario_id: id,
      versions: [...new Set(mine.map((p) => p.scenario_version))].sort((x, y) => x - y),
      ...summary,
      verdict: verdict(summary),
      comments: mine.filter((p) => p.rating_comment).map((p) => ({ at: p.last_activity_at, version: p.scenario_version, rating: p.rating, text: p.rating_comment! })),
    };
  });
  return { summary: summarize(plays), scenarios, plays };
}
