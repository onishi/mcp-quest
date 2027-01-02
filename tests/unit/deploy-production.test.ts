import { describe, expect, it } from "vitest";
import { findPreviousVersion, nearDailyRun, readUploadedVersionId, runProduction, type Deps } from "../../scripts/deploy-production";

const deployment = (id: string, created_on: string) => ({ created_on, versions: [{ version_id: id, percentage: 100 }] });

function setup(overrides: Partial<Deps> = {}) {
  const calls: string[] = [];
  const deps: Deps = {
    wrangler: (app, args) => {
      const line = args.join(" ");
      if (line.startsWith("deployments status")) return JSON.stringify(deployment("old", "2027-01-02"));
      if (line.startsWith("deployments list")) return JSON.stringify([deployment("older", "2027-01-01"), deployment("old", "2027-01-02")]);
      calls.push(`${app.dir} ${args[1]} ${args[2]}`);
      return "";
    },
    upload: (app, args) => {
      expect(args).toContain("production");
      calls.push(`${app.dir} upload`);
      return JSON.stringify({ type: "version-upload", worker_name: app.worker, version_id: "new" });
    },
    smoke: () => void calls.push("smoke"),
    wait: async () => undefined,
    log: () => undefined,
    now: () => new Date("2027-01-02T09:00:00Z"),
    commit: "abc",
    ...overrides,
  };
  return { deps, calls };
}

describe("deploy-production", () => {
  it("check changes nothing", async () => {
    const { deps, calls } = setup();
    await runProduction("check", deps);
    expect(calls).toEqual(["smoke"]);
  });

  it("game publishes only the game and then runs the smoke test", async () => {
    const { deps, calls } = setup();
    await runProduction("game", deps);
    expect(calls).toEqual(["apps/game upload", "apps/game deploy new@100%", "smoke"]);
  });

  it("all publishes evolution only after the game passed", async () => {
    const { deps, calls } = setup();
    await runProduction("all", deps);
    expect(calls).toEqual(["apps/game upload", "apps/evolution upload", "apps/game deploy new@100%", "smoke", "apps/evolution deploy new@100%"]);
  });

  it("goes back to the previous game and leaves evolution alone when the smoke test fails", async () => {
    const { deps, calls } = setup({
      smoke: () => {
        throw new Error("smoke");
      },
    });
    await expect(runProduction("all", deps)).rejects.toThrow("前の版 old に戻しました");
    expect(calls.at(-1)).toBe("apps/game deploy old@100%");
    expect(calls).not.toContain("apps/evolution deploy new@100%");
  });

  it("publishes nothing when an upload fails", async () => {
    const { deps, calls } = setup({
      upload: () => {
        throw new Error("upload");
      },
    });
    await expect(runProduction("all", deps)).rejects.toThrow("upload");
    expect(calls).toEqual([]);
  });

  it("rollback publishes the version before the current one", async () => {
    const { deps, calls } = setup();
    await runProduction("rollback", deps);
    expect(calls).toEqual(["apps/game deploy older@100%", "smoke"]);
  });

  it("refuses an unknown mode and the time around the daily run", async () => {
    const { deps, calls } = setup({ now: () => new Date("2027-01-01T19:00:00Z") });
    await expect(runProduction(undefined, deps)).rejects.toThrow("Usage");
    await expect(runProduction("game", deps)).rejects.toThrow("日次処理");
    expect(calls).toEqual([]);
    expect(nearDailyRun(new Date("2027-01-01T18:44:00Z"))).toBe(false);
    expect(nearDailyRun(new Date("2027-01-01T18:45:00Z"))).toBe(true);
    expect(nearDailyRun(new Date("2027-01-01T20:00:00Z"))).toBe(false);
  });

  it("rejects an upload to another Worker and finds no version to return to", () => {
    expect(() => readUploadedVersionId('{"type":"version-upload","worker_name":"x","version_id":"1"}', "y")).toThrow("x");
    expect(findPreviousVersion([deployment("a", "2027-01-01")], "a")).toBeUndefined();
  });
});
