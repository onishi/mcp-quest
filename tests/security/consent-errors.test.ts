import { describe, expect, it } from "vitest";
import { transactionFailure } from "../../apps/game/src/auth.js";

const libError = (description: string) => Object.assign(new Error(description), { name: "AuthorizationError", code: "invalid_request", description });

describe("consent / callback failure explanations", () => {
  it("tells a missing or foreign binding cookie apart from an expired or reused form", () => {
    const cookie = transactionFailure(libError("This authorization was not started in this browser; start again"), "consent");
    expect(cookie.message).toContain("同じブラウザー");
    expect(cookie.log).toBe("consent rejected: This authorization was not started in this browser; start again");
    expect(transactionFailure(libError("This authorization belongs to a different browser session; start again"), "consent").message).toContain("同じブラウザー");
    expect(transactionFailure(libError("This authorization expired or was already used; start again"), "consent").message).toContain("10 分");
  });

  it("falls back to a generic message for anything else", () => {
    expect(transactionFailure(new Error("boom"), "consent").message).toBe("フォームの有効期限が切れました。");
    expect(transactionFailure("weird", "callback").message).toContain("ログイン");
    expect(transactionFailure(new Error("x".repeat(1000)), "callback").log.length).toBeLessThanOrEqual(300);
  });
});
