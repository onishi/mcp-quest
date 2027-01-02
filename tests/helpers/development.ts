/**
 * The real EvolutionLedger and DevelopmentSandbox on in-memory SQLite, with a fake container.
 * Only the clock, the container's fixed commands and the model responses are simulated.
 */
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { DevelopmentRunner, DevelopmentRunsApi } from "../../apps/evolution/src/development-daily.js";
import type { RevisionTask } from "../../apps/evolution/src/development-job.js";
import { DevelopmentSandbox } from "../../apps/evolution/src/development-sandbox.js";
import { EvolutionLedger } from "../../apps/evolution/src/ledger-do.js";

export const developmentLimits = {
  LLM_DEVELOPMENT_TOKEN_BUDGET: "160000",
  LLM_DEVELOPMENT_CALL_LIMIT: "2",
  LLM_DEVELOPMENT_COST_NANODOLLARS: "1000000000",
  LLM_DEVELOPMENT_INPUT_NANODOLLARS_PER_TOKEN: "1500",
  LLM_DEVELOPMENT_OUTPUT_NANODOLLARS_PER_TOKEN: "7500",
  LLM_DEVELOPMENT_TIME_MS: "600000",
};

function storage() {
  const db = new DatabaseSync(":memory:");
  const values = new Map<string, unknown>();
  return {
    sql: {
      exec(query: string, ...params: (string | number | null)[]) {
        const rows = db.prepare(query).all(...params);
        return { toArray: () => rows };
      },
    },
    transactionSync<T>(work: () => T): T {
      db.exec("BEGIN");
      try {
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    put: async (key: string, value: unknown) => void values.set(key, value),
    get: async (key: string) => values.get(key),
    setAlarm: async () => {},
    deleteAlarm: async () => {},
  };
}

type Command = "egress" | "source" | "validate";

export class FakeContainer {
  running = false;
  starts = 0;
  readonly signals: AbortSignal[] = [];
  readonly images = { workspace: "fixture" };
  readonly files = new Map<string, string>();

  constructor(
    private readonly bases: Map<string, string>,
    private readonly hooks: { before?: (command: Command) => void | Promise<void>; exitCode?: (command: Command) => number },
  ) {}

  start() {
    this.running = true;
    this.starts++;
  }

  async destroy() {
    this.running = false;
  }

  async setInactivityTimeout() {}

  async exec(args: string[], options?: { signal?: AbortSignal }) {
    if (options?.signal) this.signals.push(options.signal);
    const command: Command = args.at(-1)!.endsWith("check-development-egress.mjs") ? "egress"
      : args.at(-1)!.endsWith("response.json") ? "validate" : "source";
    await this.hooks.before?.(command);
    const exitCode = this.hooks.exitCode?.(command) ?? 0;
    const result = (exitCode: number, stdout: string, stderr = "") => ({
      output: async () => ({ exitCode, stdout: new TextEncoder().encode(stdout), stderr: new TextEncoder().encode(stderr) }),
    });
    if (exitCode !== 0) return result(exitCode, "", "command output");
    if (command === "egress") return result(0, "");
    const task = JSON.parse(this.files.get("/tmp/revision-task.json")!) as RevisionTask;
    const source = this.bases.get(task.baseCommit);
    if (source === undefined) return result(1, "", "unknown base");
    if (command === "source") return result(0, source);
    const response = this.files.get("/tmp/revision-response.json")!;
    if (JSON.parse(response).version !== JSON.parse(source).version + 1) {
      return result(0, JSON.stringify({ ok: false, failure: { error: "version", checks: ["scope"], failed: "version" } }));
    }
    const candidate = createHash("sha1").update(task.baseCommit + response).digest("hex");
    return result(0, JSON.stringify({
      ok: true, bundle: `bundle:${candidate}`, report: { candidate, checks: ["scope", "version", "compile", "reachability"] },
    }));
  }
}

/** One Evolution deployment. `restart()` drops everything held in memory, as an eviction would. */
export function developmentWorld(overrides: Partial<typeof developmentLimits> = {}) {
  const env = { ...developmentLimits, ...overrides } as Record<string, unknown>;
  const bases = new Map<string, string>();
  const hooks: { before?: (command: Command) => void | Promise<void>; exitCode?: (command: Command) => number } = {};
  const ledgerStorage = storage();
  const boxes = new Map<string, { storage: ReturnType<typeof storage>; container: FakeContainer; instance: DevelopmentSandbox }>();
  let ledger: EvolutionLedger;
  const createLedger = () => { ledger = new EvolutionLedger({ storage: ledgerStorage } as never, env as never); };
  createLedger();
  env.LEDGER = { getByName: () => ledger, idFromName: (name: string) => name, get: () => ledger };
  const box = (taskId: string) => {
    let entry = boxes.get(taskId);
    if (!entry) {
      const container = new FakeContainer(bases, hooks);
      const parts = { storage: storage(), container };
      entry = { ...parts, instance: new DevelopmentSandbox({ id: `box-${taskId}`, ...parts } as never, env as never) };
      boxes.set(taskId, entry);
    }
    return entry;
  };
  return {
    env, bases, hooks, box,
    get ledger() { return ledger; },
    get runs() { return ledger as unknown as DevelopmentRunsApi; },
    runner: (taskId: string) => box(taskId).instance as unknown as DevelopmentRunner,
    restart() {
      createLedger();
      for (const [taskId, entry] of boxes) {
        entry.container.running = false;
        entry.instance = new DevelopmentSandbox({ id: `box-${taskId}`, storage: entry.storage, container: entry.container } as never, env as never);
      }
    },
  };
}
