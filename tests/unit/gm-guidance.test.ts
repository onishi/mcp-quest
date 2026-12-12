import { describe, expect, it } from "vitest";
import { GM_INSTRUCTIONS, TOOL_BY_NAME } from "../../packages/kernel/src/tools.js";

describe("GM guidance: telling utterances apart", () => {
  it("names the five kinds and sends only talk and actions to act", () => {
    for (const kind of ["①会話", "②行動", "③自分の確認", "④GMへの状況確認", "⑤メタな質問"]) expect(GM_INSTRUCTIONS).toContain(kind);
    expect(GM_INSTRUCTIONS).toContain("①②だけに使い、1回の発言につき最大1回");
    expect(GM_INSTRUCTIONS).toContain("③〜⑤は読み取りツールか知っている範囲で答え、act を呼ばない");
    // The old rule that sent every utterance (questions too) to act is gone.
    expect(GM_INSTRUCTIONS).not.toContain("すべて行動として扱い");
    expect(GM_INSTRUCTIONS).not.toContain("雑談や質問、台詞も talk または attempt で送る");
  });

  it("points each kind to a tool that exists", () => {
    for (const tool of ["get_character", "inspect", "observe", "get_rules", "get_play_budget", "list_characters", "resume_game", "act"]) {
      expect(TOOL_BY_NAME.has(tool), tool).toBe(true);
      expect(GM_INSTRUCTIONS).toContain(tool);
    }
  });

  it("the act tool says it advances time and is not for checks", () => {
    const d = TOOL_BY_NAME.get("act")!.description;
    expect(d).toContain("戦闘中は敵も動く");
    expect(d).toContain("持ち物・HP・状況・ルールの確認には使わず");
    expect(d).not.toContain("必ず act で送る");
  });

  it("stays a reasonable size for the client's context", () => {
    expect(GM_INSTRUCTIONS.length).toBeLessThan(5000);
  });
});
