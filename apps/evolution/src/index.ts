/**
 * evolution Worker (phase 3). Cron-only: no public HTTP surface.
 * See docs/phase3-design.md §2 and §8.
 */
import { type DailyGateApi, runDaily } from "./daily.js";

export interface Env {
  /** Service binding to the game Worker's DailyGate entrypoint. */
  GAME: DailyGateApi;
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runDaily(env.GAME).then((r) => console.log(`daily: ${r.done.length} done, ${r.failed.length} failed`)));
  },
  async fetch(): Promise<Response> {
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
