/** A small, valid, dice-free-solvable draft for the brief's region. */
export function goodDraft(brief: any, patch: (s: any) => void = () => {}, extra: Record<string, unknown> = {}) {
  const loc = brief.locations[0].id;
  const npc = brief.npcs[0];
  const scenario: any = {
    title: "なくした鍵",
    kind: "investigation",
    difficulty: 1,
    targetTurns: 10,
    maxTurns: 18,
    region: brief.region,
    hook: `${npc.name}が困った顔で言った。「倉の鍵をなくしてしまって」`,
    publicSummary: "倉の鍵がなくなった。日が暮れる前に見つける。",
    gmNotes: "鍵は井戸端の石の下。",
    tags: ["lost_key"],
    eligibility: { minLevel: 1, requiresFacts: [], forbidsFacts: [] },
    uniqueness: "unique_per_character",
    dependencies: [{ entity: npc.id, predicate: "alive" }],
    objectives: [{ id: "o_key", text: "鍵を見つける", required: true, doneWhen: { any: [{ flag: "found" }, { flag: "new_lock" }] } }],
    initialNode: "a",
    nodes: [
      { id: "a", name: "店先", location: loc, description: "店先。", targets: [{ id: "owner", name: npc.name, kind: "npc", entity: npc.id, description: "困っている。" }], exits: [{ to: "b", label: "井戸端へ" }] },
      { id: "b", name: "井戸端", location: loc, description: "井戸端。", targets: [{ id: "stone", name: "平たい石", kind: "feature", description: "苔むした石。" }], exits: [{ to: "a", label: "店先へ" }] },
    ],
    clues: [{ id: "c_stone", text: "石の下に何か光るものがある。" }],
    clocks: [{ id: "dusk", name: "日暮れ", max: 4, onFull: [{ op: "set_flag", id: "dusk" }] }],
    enemies: [],
    triggers: [
      { id: "t_owner", action: "talk", target: "owner", once: true, text: "「井戸端で落としたかもしれない」", effects: [{ op: "reveal_clue", id: "c_stone" }] },
      { id: "t_stone", action: "interact", target: "stone", option: "lift", label: "石を持ち上げる", once: true, when: { clue: "c_stone" }, text: "鍵があった。", effects: [{ op: "set_flag", id: "found" }] },
      { id: "t_lock", action: "attempt", target: "owner", gmHint: "新しい錠を付ける", accepts: [{ skill: "lore", difficulty: 13 }], onSuccess: [{ op: "set_flag", id: "new_lock" }], onFailure: [{ op: "advance_clock", id: "dusk", amount: 1 }] },
    ],
    hints: [],
    resolutions: [
      { id: "r_found", when: { flag: "found" }, outcome: "success", title: "見つかった鍵", epilogue: "鍵は戻った。", rewards: { xp: 30, gold: 5, items: [] }, worldEffects: [{ op: "set_fact", fact: "fact_gen_key_found" }] },
      { id: "r_lock", when: { flag: "new_lock" }, outcome: "success", title: "新しい錠", epilogue: "錠を替えた。", rewards: { xp: 30, gold: 5, items: [] }, worldEffects: [{ op: "set_fact", fact: "fact_gen_new_lock" }] },
      { id: "r_dusk", when: { flag: "dusk" }, outcome: "partial", title: "日暮れ", epilogue: "見つからなかった。", rewards: { xp: 10, gold: 0, items: [] } },
      { id: "r_withdraw", when: { flag: "withdrawn" }, outcome: "withdrawn", title: "手を引く", epilogue: "手を引いた。" },
      { id: "r_timeout", when: { flag: "timeout" }, outcome: "partial", title: "時間切れ", epilogue: "時間切れ。" },
      { id: "r_down", when: { flag: "down" }, outcome: "failure", title: "倒れる", epilogue: "倒れた。" },
      { id: "r_dep_lost", when: { flag: "dependency_lost" }, outcome: "partial", title: "いない", epilogue: "依頼人がいない。" },
    ],
    fallbackPolicy: [
      { when: "turn_limit", mode: "conclude", resolution: "r_timeout" },
      { when: "character_down", mode: "conclude", resolution: "r_down" },
      { when: "dependency_lost", mode: "conclude", resolution: "r_dep_lost", followup: "daily_request" },
    ],
    impactLimits: { maxXp: 45, maxGold: 20 },
  };
  patch(scenario);
  return JSON.stringify({
    ...extra,
    facts: [
      { id: "fact_gen_key_found", text: "なくした倉の鍵が、井戸端の石の下から見つかった。" },
      { id: "fact_gen_new_lock", text: "倉の錠が新しいものに替えられた。" },
    ],
    scenario,
  });
}

