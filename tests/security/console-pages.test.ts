import { describe, expect, it } from "vitest";
import { renderDashboard, renderSection, sectionTitle } from "../../apps/game/src/console.js";
import type { ConsoleSnapshot } from "../../apps/game/src/env.js";

const evil = `<script>alert(1)</script>`;
const episodes = Array.from({ length: 8 }, (_, i) => ({ updated_at: `2026-12-0${i + 1}T00:00:00Z`, account_name: i === 0 ? evil : `p${i}`, scenario_id: "goblin_village", status: "completed", summary: `ep-${i}` }));
const snap: ConsoleSnapshot = {
  world: { id: "w", name: "エルディア", day: "1", kernel_version: "0" },
  stats: { accounts: 2, episodes_completed: 8 },
  scenarios: [],
  facts: [{ id: "f1", text: evil, status: "established", visibility: "secret", established_at: "2026-12-01T00:00:00Z" }],
  episodes,
  events: [],
  accounts: [],
  feature_requests: [],
  audit: [],
};
const viewer = { sub: "u", email: "ops@example.com" };

describe("operator console pages", () => {
  it("dashboard shows stats and only the latest rows of each section, linking to the full page", () => {
    const html = renderDashboard(snap, viewer, "dev");
    expect(html).toContain("完了した冒険");
    expect(html).toContain("ep-4");
    expect(html).not.toContain("ep-5");
    expect(html).toContain(`href="/console/episodes"`);
    expect(html).toContain("すべて見る");
    expect(html).not.toContain(evil);
  });

  it("section pages list every row and escape player text", () => {
    const html = renderSection(snap, viewer, "dev", "episodes") ?? "";
    expect(html).toContain("ep-7");
    expect(html).not.toContain(evil);
    expect(html).toContain("&lt;script&gt;");
    expect(renderSection(snap, viewer, "dev", "facts")).not.toContain(evil);
  });

  it("unknown sections are not pages", () => {
    expect(renderSection(snap, viewer, "dev", "nope")).toBeUndefined();
    expect(sectionTitle("../admin")).toBeUndefined();
    expect(sectionTitle("audit")).toBe("監査ログ");
  });
});
