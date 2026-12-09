import { describe, expect, it } from "vitest";
import { appHandler } from "../../apps/game/src/app.js";

const evil = `<script>alert(1)</script>`;
function envWith(events: string[]) {
  const stub = {
    publicSnapshot: async () => ({
      ok: true,
      result: { world: { id: "w", name: "エルディア", intro: "紹介", day: "2026-12-11" }, stats: { accounts: 3, completed_adventures: 5 }, events },
    }),
  };
  return { WORLD: { idFromName: () => "id", get: () => stub }, WORLD_INSTANCE: "dev" } as any;
}

describe("public page (phase 3, 3-3)", () => {
  it("lists the recent events as escaped plain text", async () => {
    const res = await appHandler.fetch(new Request("https://example.test/"), envWith(["街道の盗賊が追い払われた。", evil]));
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("最近の出来事");
    expect(html).toContain("<li>街道の盗賊が追い払われた。</li>");
    expect(html).not.toContain(evil);
    expect(html).toContain("&lt;script&gt;");
  });

  it("shows no events section before any daily report", async () => {
    const html = await (await appHandler.fetch(new Request("https://example.test/"), envWith([]))).text();
    expect(html).not.toContain("最近の出来事");
    expect(html).toContain("遊び方");
  });
});
