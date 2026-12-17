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

  it("does not show the adventure log (console only)", async () => {
    const html = await (await appHandler.fetch(new Request("https://example.test/"), envWith(["街道の盗賊が追い払われた。"]))).text();
    expect(html).not.toContain("冒険録");
  });

  it("has link-preview tags (Open Graph, X card) with the title image as an absolute URL", async () => {
    const html = await (await appHandler.fetch(new Request("https://example.test/"), envWith([]))).text();
    expect(html).toContain('<meta property="og:image" content="https://example.test/og-image.jpg">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('<meta name="twitter:image" content="https://example.test/og-image.jpg">');
    expect(html).toContain('<meta property="og:title" content="MCP Quest — MCPサーバーで遊ぶテーブルトークRPG">');
    expect(html).toContain('<meta property="og:url" content="https://example.test/">');
  });

  it("shows the title logo and links the icons, and the CSP allows only same-origin images", async () => {
    const res = await appHandler.fetch(new Request("https://example.test/"), envWith([]));
    const html = await res.text();
    expect(html).toContain('<h1 class="logo"><img src="/logo.webp" alt="MCP Quest"');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
    expect(html).toContain('href="/favicon.ico"');
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("img-src 'self'");
    expect(csp).toContain("default-src 'none'");
  });

  it("explains how to play and the rules, without the player counts", async () => {
    const html = await (await appHandler.fetch(new Request("https://example.test/"), envWith([]))).text();
    expect(html).toContain("<h2>ルール</h2>");
    expect(html).toContain("3回分まで貯まります");
    expect(html).toContain("世界の今後に影響するかもしれません");
    expect(html).not.toContain("このページには出ません");
    expect(html).toContain("1d20（20面ダイス1個）＋修正値");
    expect(html).toContain("筋力・敏捷・知力・意志・魅力・知覚");
    expect(html).not.toContain("冒険者 3 人");
    expect(html).not.toContain("完了した冒険");
    expect(html).not.toContain("毎朝 4 時に更新");
  });

  it("puts how to play and the MCP URL first, right under the logo", async () => {
    const html = await (await appHandler.fetch(new Request("https://example.test/"), envWith(["街道の盗賊が追い払われた。"]))).text();
    const at = (x: string) => html.indexOf(x);
    expect(at('<p class="key"><code id="mcp-url">https://example.test/mcp</code></p>')).toBeGreaterThan(0);
    expect(at("<h2>遊び方</h2>")).toBeLessThan(at("の現在"));
    expect(at("<h2>遊び方</h2>")).toBeLessThan(at("<h2>最近の出来事</h2>"));
    expect(at('class="logo"')).toBeLessThan(at("<h2>遊び方</h2>"));
    expect(html).toContain('<p class="lead">MCPサーバーで遊ぶテーブルトークRPG</p>');
    expect(html).toContain("<title>MCP Quest — MCPサーバーで遊ぶテーブルトークRPG</title>");
    expect(at("テーブルトークRPG</p>")).toBeLessThan(at("一日一話"));
  });
});

describe("HEAD on public routes (uptime monitors)", () => {
  for (const path of ["/", "/lore", "/api/world", "/healthz"]) {
    it(`answers HEAD ${path} like GET, without a body`, async () => {
      const env = envWith([]);
      env.WORLD.get = () => ({
        publicSnapshot: async () => ({ ok: true, result: { world: { id: "w", name: "エルディア", intro: "紹介", day: "2026-12-11" }, stats: {}, events: [] } }),
        publicLore: async () => ({ ok: true, result: { world: { id: "w", name: "エルディア" }, entries: [] } }),
      });
      const get = await appHandler.fetch(new Request(`https://example.test${path}`), env);
      const head = await appHandler.fetch(new Request(`https://example.test${path}`, { method: "HEAD" }), env);
      expect(get.status).toBe(200);
      expect(head.status).toBe(200);
      expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
      expect(await head.text()).toBe("");
    });
  }

  it("still rejects other methods on the world snapshot", async () => {
    const res = await appHandler.fetch(new Request("https://example.test/api/world", { method: "POST" }), envWith([]));
    expect(res.status).toBe(404);
  });
});
