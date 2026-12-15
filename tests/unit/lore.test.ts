import { describe, expect, it } from "vitest";
import { loreDefinitionErrors } from "@mcp-quest/kernel";
import { eldiaWorld } from "@mcp-quest/world";
import { appHandler } from "../../apps/game/src/app.js";
import { makeKernel } from "../helpers/world.js";

const fact = (id: string) => eldiaWorld.facts.find((f) => f.id === id)!;
const SECRETS = [...eldiaWorld.npcs.flatMap((n) => [...n.secrets, ...n.goals, ...n.fears]), ...eldiaWorld.facts.filter((f) => f.visibility === "secret").map((f) => f.text)];

describe("lore definitions (phase 5, 5-1)", () => {
  it("the world's entries are valid", () => {
    expect(loreDefinitionErrors(eldiaWorld)).toEqual([]);
    expect(eldiaWorld.lore!.some((e) => e.answers)).toBe(true);
  });

  it("rejects secret answers, answers outside one exclusive group, unknown regions and duplicates", () => {
    const bad = {
      ...eldiaWorld,
      lore: [
        { id: "x", title: "t", region: "riefen", summary: "s", answers: ["fact_well_seal"] },
        { id: "y", title: "t", region: "riefen", summary: "s", answers: ["fact_well_closed", "fact_goblin_truce"] },
        { id: "z", title: "t", region: "riefen", summary: "s", answers: ["fact_alan_bran_reconciled", "fact_highway_bandits_driven"] },
        { id: "z", title: "t", region: "nowhere", summary: "s" },
        { id: "w", title: "t", region: "riefen", summary: "s", answers: ["fact_nope"] },
      ],
    };
    const errors = loreDefinitionErrors(bad).join("\n");
    expect(errors).toContain("x: answer fact_well_seal is a secret fact");
    expect(errors).toContain("y: answers span several groups");
    expect(errors).toContain("z: answers need an exclusive group");
    expect(errors).toContain("z: duplicate lore id");
    expect(errors).toContain("z: unknown region nowhere");
    expect(errors).toContain("w: answer fact_nope is not a known fact");
  });
});

describe("public lore (phase 5, 5-1)", () => {
  function world() {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const put = (id: string, status: string) =>
      kernel.sql.run(
        "INSERT INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES (?, ?, ?, 'public', '[]', ?)",
        id,
        fact(id).text,
        status,
        now.toISOString(),
      );
    return { kernel, put, setNow: (d: Date) => (now = d) };
  }
  const entry = (kernel: any, id: string) => kernel.publicLore().entries.find((e: any) => e.id === id);

  it("open questions show title and summary only, known lore shows its summary", () => {
    const { kernel } = world();
    const l = kernel.publicLore();
    expect(entry(kernel, "lore_riefen")).toMatchObject({ status: "known", region_name: "リーフェン村" });
    const well = entry(kernel, "lore_riefen_well");
    expect(well.status).toBe("unsolved");
    expect(well).not.toHaveProperty("answer");
    const text = JSON.stringify(l);
    for (const id of ["fact_well_restored", "fact_well_closed", "fact_seal_in_chapel"]) expect(text).not.toContain(fact(id).text);
    for (const s of SECRETS) expect(text).not.toContain(s);
  });

  it("an answer becomes the entry's settled text the morning after (once the daily report ran), and the second solver does not change it", () => {
    const { kernel, put, setNow } = world();
    put("fact_well_closed", "established");
    // Two people solved it the same day: the later ending is personal history (status personal).
    put("fact_well_restored", "personal");
    expect(entry(kernel, "lore_riefen_well").status).toBe("unsolved"); // not before the report
    setNow(new Date("2026-12-10T19:30:00Z"));
    kernel.dailySnapshot("2026-12-10");
    kernel.dailyReport("2026-12-10");
    const well = entry(kernel, "lore_riefen_well");
    expect(well).toMatchObject({ status: "settled", answer: fact("fact_well_closed").text });
    expect(JSON.stringify(kernel.publicLore())).not.toContain(fact("fact_well_restored").text);
    expect(JSON.stringify(kernel.publicLore())).not.toContain("2026-12-10");
  });

  it("an answer replaced later keeps its place, with what came after", () => {
    const { kernel, put, setNow } = world();
    put("fact_weide_ferry_vacant", "superseded");
    put("fact_weide_ferry_nele", "established");
    setNow(new Date("2026-12-10T19:30:00Z"));
    kernel.dailyReport("2026-12-10");
    expect(entry(kernel, "lore_weide_ferry")).toMatchObject({ status: "settled", answer: fact("fact_weide_ferry_nele").text });
    expect(entry(kernel, "lore_weide_ferry")).not.toHaveProperty("later");
  });
});

describe("public lore page (phase 5, 5-1)", () => {
  const evil = `<script>alert(1)</script>`;
  function envWith(entries: unknown[]) {
    const stub = {
      publicLore: async () => ({ ok: true, result: { world: { name: "エルディア" }, entries } }),
      publicSnapshot: async () => ({ ok: true, result: { world: { id: "w", name: "エルディア", intro: "紹介", day: "2026-12-15" }, stats: { accounts: 0, completed_adventures: 0 }, events: [] } }),
    };
    return { WORLD: { idFromName: () => "id", get: () => stub }, WORLD_INSTANCE: "dev" } as any;
  }

  it("renders entries by region, marks open questions and escapes text", async () => {
    const res = await appHandler.fetch(
      new Request("https://example.test/lore"),
      envWith([
        { id: "a", title: "古井戸", region: "riefen", region_name: "リーフェン村", summary: "光る。", status: "unsolved" },
        { id: "b", title: "鐘", region: "riefen", region_name: "リーフェン村", summary: "鳴らない。", status: "settled", answer: evil },
        { id: "c", title: "宿場", region: "weide", region_name: "宿場町ヴァイデ", summary: "賑やか。", status: "known" },
      ]),
    );
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("<h1>エルディア百科事典</h1>");
    expect(html).toContain("<h2>リーフェン村</h2>");
    expect(html).toContain("<h2>宿場町ヴァイデ</h2>");
    expect(html).toContain('古井戸 <span class="badge">未解明</span>');
    expect(html).toContain("冒険で明らかになったこと");
    expect(html).not.toContain(evil);
    expect(html).toContain('<meta property="og:url" content="https://example.test/lore">');
  });

  it("the top page links to it", async () => {
    const html = await (await appHandler.fetch(new Request("https://example.test/"), envWith([]))).text();
    expect(html).toContain('<a href="/lore">エルディア百科事典</a>');
  });
});
