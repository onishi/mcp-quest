import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import trial from "../../scripts/stage-daily-development.js";
import { deployAllowed, retryCron, trialConfig } from "../../scripts/staging-daily-trial-config.js";
import { developmentWorld } from "../helpers/development.js";

vi.mock("@cloudflare/sandbox", () => ({
  Files: class {
    constructor(private readonly container: { files: Map<string, string> }) {}
    async writeFile(path: string, content: string) {
      this.container.files.set(path, content);
    }
  },
}));

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const commit = "a".repeat(40);
const taskId = "issue90-test";
const config = () => trialConfig(read("apps/evolution/wrangler.jsonc"), taskId, commit);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

it("changes only the staging Worker's entrypoint, Cron and development variables", () => {
  const raw = read("apps/evolution/wrangler.jsonc");
  const { env: _production, ...normal } = JSON.parse(raw.slice(raw.indexOf("{")));
  const { main, triggers, vars, ...rest } = config();
  const { main: _main, triggers: _triggers, vars: normalVars, ...normalRest } = normal;
  expect(rest).toEqual(normalRest);
  expect(main).toBe("../../scripts/stage-daily-development.ts");
  expect(triggers.crons).toEqual(["0 19 * * *", retryCron]);
  expect(vars).toMatchObject(normalVars);
  expect(Object.keys(vars).filter((name) => !(name in normalVars)).every((name) => name.includes("DEVELOPMENT"))).toBe(true);
  expect(vars.DEVELOPMENT_LIVE_TRIAL).toBeUndefined();
  expect(() => trialConfig(raw, "issue12-escort-herbs", commit)).toThrow("issue90-*");
  expect(() => trialConfig(raw.replace("mcp-quest-evolution", "other"), taskId, commit)).toThrow("staging Evolution Worker");
});

it("allows deploys only away from the 04:00 JST runs", () => {
  const at = (time: string) => deployAllowed(Date.parse(`2027-01-10T${time}:00+09:00`));
  expect([at("03:14"), at("05:01"), at("12:00"), at("23:59")]).toEqual([true, true, true, true]);
  expect([at("03:16"), at("04:00"), at("04:30"), at("04:59")]).toEqual([false, false, false, false]);
});

it("stops on the first morning, resumes on the second, and spends nothing on retries", async () => {
  const world = developmentWorld({ LLM_DEVELOPMENT_CALL_LIMIT: "1" });
  world.bases.set(commit, read("world/scenarios/goblin_village.json"));
  const env = {
    ...config().vars, LEDGER: world.env.LEDGER, SANDBOX: { getByName: world.runner },
    GAME: { pendingDays: async () => ({ ok: true, result: [] }) },
  };
  // A real model call would go through the global fetch.
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const fire = async (time: string) => {
      vi.setSystemTime(Date.parse(`${time}+09:00`));
      log.mockClear();
      const work: Promise<unknown>[] = [];
      const ctx = { waitUntil: (promise: Promise<unknown>) => void work.push(promise) };
      await trial.scheduled({} as never, env as never, ctx as never);
      await Promise.all(work);
      world.restart();
      const lines = log.mock.calls;
      return {
        line: String(lines.find(([text]) => String(text).startsWith("development:"))?.[0]),
        report: JSON.parse(String(lines.find(([text]) => text === "daily-trial")?.[1])),
      };
    };
    const first = await fire("2027-01-10T04:00:05");
    expect(first.line).toContain("eldia:2027-01-10:development finished task=issue90-test reason=call_limit next=resume saved_responses=1 checks=scope");
    expect(first.line).toContain("calls=1 tokens=200");
    expect(first.report).toMatchObject({ busy: false, savedResponses: 1, candidate: null, bundle: false });
    const retry = await fire("2027-01-10T04:30:05");
    expect(retry.line).toContain("recorded task=issue90-test reason=call_limit");
    expect(retry.report).toEqual(first.report);

    const second = await fire("2027-01-11T04:00:05");
    expect(second.line).toContain("eldia:2027-01-11:development finished task=issue90-test resumed_from=eldia:2027-01-10:development reason=complete");
    expect(second.line).toContain("saved_responses=2 checks=scope,version,compile,reachability");
    expect(second.line).toContain("calls=1 tokens=500");
    expect(second.report).toMatchObject({ busy: false, savedResponses: 2, bundle: true });
    expect(second.report.runs).toHaveLength(2);
    expect((await fire("2027-01-11T04:30:05")).report).toEqual(second.report);

    // A late restore is harmless: the finished task never starts again.
    expect((await fire("2027-01-12T04:00:05")).line).toBe("development: no approved task to run");
    expect(world.box(taskId).container.starts).toBe(2);
    expect(network).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
    network.mockRestore();
  }
});
