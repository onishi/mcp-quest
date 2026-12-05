import { describe, expect, it } from "vitest";
import { actorOf, handleConsoleAction, isSameOrigin, parseAction, renderAccount } from "../../apps/game/src/console-ops.js";
import type { Env } from "../../apps/game/src/env.js";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const ORIGIN = "https://mcp-quest.example";
const viewer = { sub: "u1", email: "ops@example.com" };
const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const post = (path: string, body: Record<string, string>, headers: Record<string, string> = { origin: ORIGIN, "sec-fetch-site": "same-origin" }) =>
  new Request(`${ORIGIN}${path}`, { method: "POST", body: fd(body), headers });

/** Env whose World DO stub runs the real kernel (mirrors WorldDO.admin for the ops the console uses). */
function envFor(kernel: ReturnType<typeof makeKernel>["kernel"]): Env {
  const wrap = (fn: () => unknown) => {
    try {
      return { ok: true, result: fn() };
    } catch (e) {
      return { ok: false, error: { code: "ERR", message: (e as Error).message } };
    }
  };
  const stub = {
    admin: async (op: string, a: Record<string, unknown>) =>
      wrap(() => {
        const actor = String(a.actor);
        switch (op) {
          case "accountActivity":
            return kernel.getAccountActivity(String(a.accountId));
          case "suspend":
            return kernel.setAccountStatus(actor, String(a.accountId), "suspended", String(a.reason));
          case "restore":
            return kernel.setAccountStatus(actor, String(a.accountId), "active", String(a.reason));
          case "restrict":
            return kernel.addRestriction(actor, { accountId: String(a.accountId), scope: String(a.scope), reason: String(a.reason), expiresAt: a.expiresAt as string | undefined });
          case "lift":
            return kernel.liftRestriction(actor, String(a.restrictionId), String(a.reason));
          case "refund":
            return kernel.refundCredit(actor, String(a.accountId), String(a.reason));
          default:
            throw new Error(op);
        }
      }),
  };
  return { WORLD: { idFromName: () => "id", get: () => stub } } as unknown as Env;
}

describe("console operations: request checks", () => {
  it("only accepts same-origin POSTs", () => {
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}))).toBe(true);
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}, {}))).toBe(false); // neither header
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}, { origin: "https://evil.example" }))).toBe(false);
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}, { origin: ORIGIN, "sec-fetch-site": "cross-site" }))).toBe(false);
    // browsers send Origin: null for same-origin posts from no-referrer pages (seen in production)
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}, { origin: "null", "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}, { "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}, { origin: "null", "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}, { origin: "null" }))).toBe(false);
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}, { origin: "https://evil.example", "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isSameOrigin(post("/console/accounts/a/suspend", {}, { "sec-fetch-site": "same-site" }))).toBe(false);
  });

  it("validates the operation, ids, reason, scope and expiry", () => {
    const now = Date.parse("2026-12-05T00:00:00Z");
    expect(parseAction("/console/accounts/acc_1/suspend", fd({ reason: "spam" }))).toEqual({ op: "suspend", accountId: "acc_1", reason: "spam" });
    expect(parseAction("/console/accounts/acc_1/delete", fd({ reason: "spam" }))).toHaveProperty("error");
    expect(parseAction("/console/accounts/a%2Fb/suspend", fd({ reason: "spam" }))).toHaveProperty("error");
    expect(parseAction("/console/accounts/acc_1/suspend", fd({ reason: " x " }))).toHaveProperty("error");
    expect(parseAction("/console/accounts/acc_1/restrict", fd({ reason: "spam", scope: "admin", expires_days: "" }))).toHaveProperty("error");
    expect(parseAction("/console/accounts/acc_1/restrict", fd({ reason: "spam", scope: "all", expires_days: "9999" }))).toHaveProperty("error");
    expect(parseAction("/console/accounts/acc_1/restrict", fd({ reason: "spam", scope: "game:play", expires_days: "7" }), now)).toEqual({
      op: "restrict",
      accountId: "acc_1",
      reason: "spam",
      scope: "game:play",
      expiresAt: "2026-12-12T00:00:00.000Z",
    });
    expect(parseAction("/console/accounts/acc_1/lift", fd({ reason: "ok now", restriction_id: "<x>" }))).toHaveProperty("error");
    expect(actorOf(viewer)).toBe("access:ops@example.com");
    expect(actorOf({ sub: "svc" })).toBe("access:svc");
  });
});

describe("console operations against the kernel", () => {
  it("suspends, restricts, lifts, refunds and restores with audit entries by the Access operator", async () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    const env = envFor(kernel);
    const run = async (op: string, body: Record<string, string>) => {
      const res = await handleConsoleAction(post(`/console/accounts/${acc}/${op}`, body), env, viewer, `/console/accounts/${acc}/${op}`);
      expect(res.status, op).toBe(303);
      expect(res.headers.get("location")).toBe(`/console/accounts/${acc}?done=${op}`);
    };

    await run("suspend", { reason: "abuse report" });
    expect(() => kernel.call(acc, "get_my_account", {})).toThrow(/停止/);
    await run("restore", { reason: "resolved" });
    expect(kernel.call(acc, "get_my_account", {})).toBeDefined();

    await run("restrict", { reason: "cool down", scope: "game:play", expires_days: "1" });
    expect(() => kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "goblin_village", request_id: rid() })).toThrow(/制限/);
    const rst = (kernel.getAccountActivity(acc).restrictions as Array<{ id: string }>)[0]!.id;
    await run("lift", { reason: "lifted early", restriction_id: rst });
    expect(kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "goblin_village", request_id: rid() })).toBeDefined();

    await run("refund", { reason: "server failure" });

    const audit = (kernel.auditLog() as Array<{ actor: string; action: string; target: string }>).filter((r) => r.target === acc && r.action !== "account.create");
    expect(audit.map((r) => r.action).sort()).toEqual(["account.restore", "account.suspend", "credit.refund", "restriction.add", "restriction.lift"].sort());
    expect(new Set(audit.map((r) => r.actor))).toEqual(new Set(["access:ops@example.com"]));
  });

  it("rejects cross-site posts, unknown accounts and lifting another account's restriction without changing state", async () => {
    const { kernel } = makeKernel();
    const a = newPlayer(kernel, "A");
    const b = newPlayer(kernel, "B");
    const env = envFor(kernel);
    const cross = await handleConsoleAction(
      post(`/console/accounts/${a}/suspend`, { reason: "csrf" }, { origin: "https://evil.example" }),
      env,
      viewer,
      `/console/accounts/${a}/suspend`,
    );
    expect(cross.status).toBe(403);
    expect((kernel.getAccountActivity(a).account as { status: string }).status).toBe("active");

    const missing = await handleConsoleAction(post("/console/accounts/acc_nope/refund", { reason: "test" }), env, viewer, "/console/accounts/acc_nope/refund");
    expect(missing.status).toBe(404);

    const { restriction_id } = kernel.addRestriction("t", { accountId: b, scope: "all", reason: "b only" });
    const wrong = await handleConsoleAction(
      post(`/console/accounts/${a}/lift`, { reason: "mixup", restriction_id }),
      env,
      viewer,
      `/console/accounts/${a}/lift`,
    );
    expect(wrong.status).toBe(400);
    expect((kernel.getAccountActivity(b).restrictions as Array<{ lifted_at: string | null }>)[0]!.lifted_at).toBeNull();
    // nothing was done by the console operator
    expect((kernel.auditLog() as Array<{ actor: string }>).some((r) => r.actor.startsWith("access:"))).toBe(false);
  });

  it("renders the account page with escaped player text and lift buttons only for active restrictions", () => {
    const now = Date.parse("2026-12-05T00:00:00Z");
    const evil = "<img src=x onerror=alert(1)>";
    const html = renderAccount(
      {
        account: { account_id: "acc_1", display_name: evil, role: "player", status: "active", trust_level: "newcomer", created_at: "2026-12-01T00:00:00Z" },
        restrictions: [
          { id: "rst_a", scope: "game:play", reason: evil, expires_at: null, created_at: "2026-12-02T00:00:00Z", lifted_at: null, created_by: "x" },
          { id: "rst_b", scope: "all", reason: "old", expires_at: "2026-12-03T00:00:00Z", created_at: "2026-12-02T00:00:00Z", lifted_at: null, created_by: "x" },
        ],
        events: [],
      },
      1,
      [],
      now,
      "suspend",
    );
    expect(html).not.toContain(evil);
    expect(html).toContain("アカウントを停止しました。");
    expect(html).toContain('value="rst_a"');
    expect(html).not.toContain('value="rst_b"');
    expect(html).toContain("期限切れ");
    expect(html).toContain('action="/console/accounts/acc_1/suspend"');
  });
});
