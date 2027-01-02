# Scenario DSL（schemaVersion 1）

シナリオは筋書きではなく「状況」を JSON で記述する。スキーマの正本は `packages/scenario-dsl/src/schema.ts`、例は `world/scenarios/*.json`。
任意コード・式・ネットワーク・ループは書けない。条件と効果は登録済みの語彙だけ。

## 構成要素

| 要素 | 内容 |
|---|---|
| `nodes` | 場面。`location`（世界の場所 ID）、`targets`（npc / object / feature / enemy）、`exits`（`requires` 条件付き可）、`onEnter`。任意の `descriptionVariants`（1〜7本）で、`description` を含む候補から冒険ごとに1本を表示する（[執筆ガイド](scenario-authoring.md#冒険ごとに道中の描写を変える)） |
| `clues` | 手がかり。`fact` を指定するとキャラクターの既知情報になる |
| `clocks` | 進行する危機。満ちると `onFull` を一度だけ実行 |
| `enemies` | 戦闘で使う敵（世界の `monsters` を参照） |
| `triggers` | 行動への反応。`action`（investigate / talk / interact / use_item / move / attempt）+ `target` / `option` / `approach` / `item`、`when`、`once`、`check`（技能・難易度）、`effects` / `onSuccess` / `onFailure` |
| `hints` | 行き詰まったときに GM へ渡すさりげないヒント（`when` / `until` 条件付き）。選択肢ではなく描写の素材として書く |
| `resolutions` | 決着。`when` が満たされた時点で Kernel が完了・報酬・世界への影響を確定 |
| `fallbackPolicy` | `turn_limit` / `character_down` / `dependency_lost` 時の決着（必須） |
| `dependencies` | 前提となる人物（例: `npc_grik` が alive）。失われると `dependency_lost` |
| `impactLimits` | 報酬の上限 |

### 複数の攻略法を作る（`attempt` + `accepts`）

障害は「特定の行動」ではなく「突破できる技能の集合」として書く。プレイヤーの自由な発想を GM が技能に対応付け、どれかに当てはまれば仕掛けが動く。

```json
{ "id": "t_sentry_bypass", "action": "attempt", "target": "sentry_post",
  "gmHint": "見張りをやり過ごす・騙す・気を逸らす・岩場をよじ登って回り込む",
  "accepts": [{ "skill": "stealth", "difficulty": 12 }, { "skill": "deception", "difficulty": 12 },
              { "skill": "acrobatics", "difficulty": 13 }, { "skill": "athletics", "difficulty": 14 }],
  "onSuccess": [{ "op": "set_flag", "id": "sentry_dealt" }], "onFailure": [{ "op": "advance_clock", "id": "alarm", "amount": 1 }] }
```

設計の目安: 重要な障害には 3 系統以上の解決（戦う / 話す / 忍ぶ・工夫する / 道具を使う）を用意し、失敗しても別の道が残るようにする。繰り返し同じ台詞を返すだけのトリガーは置かない（自由会話の邪魔になる）。

### 条件（Cond）

`{flag}` `{clue}` `{node}` `{clock, gte}` `{defeated}` `{hasItem}` `{goldGte}` `{turnGte}` `{combat}` `{worldFact}` `{knows}` `{relationGte}` `{not}` `{all}` `{any}`。
`light` フラグは Kernel が設定する（灯火の呪文、松明・ランタン）。

世界と人物の状態を見る条件（`docs/phase2-design.md` §2 A2）:

| 条件 | 真になるとき | 評価の時点 |
|---|---|---|
| `{ "worldFact": "fact_x" }` | その事実が世界の正史（`established`）である | **冒険の開始時に固定**（スナップショット）。冒険中に他の人が事実を確定させても筋は変わらない。置き換え済み・個人の歴史は偽 |
| `{ "knows": "fact_x" }` | このキャラクターがその事実を知っている（個人の歴史を含む） | 随時 |
| `{ "relationGte": { "npc": "npc_x", "value": 5 } }` | このキャラクターとその NPC の関係値が value 以上（-100〜100） | 随時 |

- 人によって結果が変わる条件なので、**これらに頼らずに到達できる success の決着が最低 1 つ必要**（コンパイルエラー）。条件は冒頭の描写・追加の対象・近道・別の結末に使う。
- 条件はプレイヤー向けのレスポンスに出ない（対象が見える・出口が開く、という結果だけが出る）。秘密の事実を条件に使ってよい。
- 2-4 より前に始まった冒険にはスナップショットがなく、`worldFact` は偽になる（既存シナリオは使っていない）。

### 効果（Effect）

`reveal_clue` `set_flag` `clear_flag` `advance_clock` `move_to` `damage` `heal` `give_item` `take_item` `gold` `start_combat` `end_combat` `defeat` `narrate` `relation`

### 世界への影響（resolution.worldEffects）

`set_fact`（public / private）、`set_entity_status`（alive / dead / missing / departed）。

事実の定義（`world/initial/<地域>.ts` の `facts`）には次を付けられる（`docs/phase2-design.md` §2 A1）。

- `group`: 同じ問いへの答え（例: `goblin_fate`）。世界の正史になるのは最初に確定した 1 つだけ。後から同じグループの別の事実に到達したキャラクターには、その事実が既知（個人の歴史）として残り、世界の事実・`world_news`・決着の `world_changes` には出ない。1 つの決着で同じグループの事実を 2 つ立てるとコンパイルエラー。
- `supersedes`: 確定したとき、指定した事実を `superseded`（歴史）にする。削除はしない。置き換えられた事実は `requiresFacts` / `forbidsFacts` の判定に使われない。

冒険の開始条件（`eligibility`）: `requiresFacts`（すべて確定済み）、`forbidsFacts`（どれかが確定済みなら開始できない）、`requiresAnyFacts`（2 つ以上を挙げ、どれか 1 つが確定済み。同じ問いの複数の結末のどれでも開く続編に使う）。

すでに確定済みの同じ事実に別のキャラクターが到達した場合は、世界のイベントを増やさず、そのキャラクターの既知にだけ加える。

## コンパイラの検査

- スキーマ・型（未知のフィールドや op は拒否）
- ID 参照（ノード、手がかり、時計、敵、アイテム、NPC、場所、事実。条件の `worldFact` / `knows` / `relationGte` を含む）
- 世界の事実・既知・関係に頼らずに到達できる success の決着があること
- 全ノードの到達可能性
- 必須目標・解決条件の充足可能性（静的な過大近似）
- 終了可能性: 撤退の決着、`turn_limit` と `character_down` の代替処理、依存がある場合の `dependency_lost`
- 1トリガーあたりの効果数上限（時計の連鎖を含む）、時計の連鎖禁止
- 報酬が `impactLimits` 以内
- `uniqueness: "repeatable"`（定型、何度でも遊べる）のシナリオは `worldEffects` を持てない（世界の事実を変えない）
- 公開テキスト（hook / publicSummary）に秘密の事実 ID を含まない
- digest（SHA-256）を付与。公開後に内容を変えるときは `version` を上げる

`npm run check:scenarios` で全シナリオを検証し、`npm test` のシミュレーションで終了性と不変条件を確認する。`npm run sim:report` はランダム方策の参考値（中央値の物語ターン、作者の決着・目標ターン内・時間切れ・戦闘不能の割合）をシナリオごとに出す。

`start_combat` は撃破済みの敵を出し直さない。残る敵がいなければ戦闘は始まらない（2026-12-09 修正。以前は敵のいない戦闘になり、攻撃対象がないまま終わらなかった）。その状態で保存された冒険は、Kernel が読み込むときに戦闘外として扱い、次の行動で直った状態を保存する（`parseEpisodeState`）。

## 新しいシナリオを追加する手順

企画とチェックリストは `docs/scenario-authoring.md`。

1. `world/scenarios/<id>.json` を書く（既存シナリオをひな形にする）。
2. 必要な場所・NPC・事実を地域のファイル（`world/initial/riefen.ts` など）に、アイテムを `world/initial/eldia.ts` に追加する。
3. `world/index.ts` の `scenarioSources` に登録する。
4. `npm run check:scenarios` と `npm test` を通す。可能ならダイスに頼らない解決経路のテストを `tests/unit/scenarios.test.ts` に追加する。

### 繰り返し依頼の偶数回の受注

`uniqueness: "repeatable"` では、同じキャラクターが同じシナリオ ID を受けた回数（撤退・旧版を含む）に応じて、開始時に再受注の導入を添える。
任意の `evenVisit: { hook, gmNotes }` があれば、偶数回はこの導入と GM 向け補足に切り替え、開始時に `even_visit` フラグを立てる。
対象の表示、会話、ヒント、解決行動も同じ条件で出し分ける。中断・再開では回数を数え直さない。
