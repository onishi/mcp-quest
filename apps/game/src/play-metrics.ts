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

export interface EpisodePlay {
  episode_id: string;
  scenario_id: string;
  status: string;
  outcome: string | null;
  account_name: string | null;
  character_name: string | null;
  rating: number | null;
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
    status: t.status,
    outcome: t.outcome,
    account_name: t.account_name,
    character_name: t.character_name,
    rating: t.rating,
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

export function playMetrics(timelines: PlayTimeline[], now = Date.now()) {
  const plays = timelines.map((t) => episodePlay(t, now));
  const scenarios = [...new Set(plays.map((p) => p.scenario_id))].sort().map((id) => ({ scenario_id: id, ...summarize(plays.filter((p) => p.scenario_id === id)) }));
  return { summary: summarize(plays), scenarios, plays };
}
