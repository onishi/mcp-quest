# Player MCP 契約（MVP）

エンドポイント: `POST /mcp`（Streamable HTTP、ステートレス、JSON レスポンス）。OAuth 2.1 Bearer トークン必須。
ツール定義の正本: `packages/kernel/src/tools.ts`。サーバー指示（GM 指針）は `initialize` の `instructions` と `resume_game.gm_guidance` で返す。

各ツールは `structuredContent` に構造化結果を、`content[0].text` に定型の1行要約 + 同じ JSON を返す（LLM 生成なし）。

## ツール

| ツール | 種別 | 入力 | 概要 |
|---|---|---|---|
| `get_my_account` | 読み取り | — | アカウント、制限、冒険権、自分の提案 `my_proposals`（`propose` の新しい10件: 本人の言葉、状態とその説明 `status_text`、運営のひとこと `note`。重複としてまとめたものは `merged: true` で、まとめ先の状態に従う。運営者・理由・他人の言葉は含まない） |
| `list_characters` | 読み取り | — | 自分のキャラクター |
| `create_character` | 書き込み | name, race, class, background?, request_id | 1アカウント2人まで。2人目はアカウントで冒険を1つ終えてから（未満・上限超過は `CONFLICT`）。冒険権と同時進行の冒険1つはアカウントで共有 |
| `resume_game` | 読み取り | character_id?（省略時は進行中の冒険があるキャラクター、なければ最後に冒険を始めたキャラクター、なければ最初に作ったキャラクター） | 現状、進行中の冒険（あらすじ付き）、前回の結果、世界ニュース（プレイで確定した公開の正史の新しい5件。初期設定は含まない。置き換えた事実があれば「（以前は「…」）」を付ける）、公開された自分の提案 `proposal_news`（まだ伝えていないものだけ。返した時点で伝えたものとして記録し、二度は返さない）、GM 指針。キャラクター未作成なら `character: null`。ほかのキャラクターがいれば `other_characters`（character_id・名前・レベル） |
| `get_adventures` | 読み取り | character_id | 冒険候補と参加可否・理由。`active_character_id` はアカウントで進行中の冒険のキャラクター（別のキャラクターなら `next_step` で案内） |
| `start_adventure` | 書き込み | character_id, adventure_id, request_id | 冒険権を1消費して開始 |
| `observe` | 読み取り | episode_id | 場面、見えている対象、出口、戦闘、既知の手がかり、turn。他の冒険の決着で場所が変わっていれば `scene.location_changes`（冒険開始時点の正史。遊んでいるシナリオ自身が決着させうる事実は除く） |
| `inspect` | 読み取り | episode_id, target_id | 対象・手がかり・所持品の既知情報 |
| `get_actions` | 読み取り | episode_id | 実行可能な行動とパラメータ候補 |
| `act` | 書き込み | episode_id, action_id, parameters?, expected_turn, request_id | 意思決定1回分を原子的に処理 |
| `pause_adventure` | 書き込み | episode_id, request_id | 中断（再開は冒険権を消費しない） |
| `get_character` | 読み取り | character_id | キャラクターシート |
| `get_history` | 読み取り | character_id, cursor?, limit? | 出来事と過去の冒険 |
| `get_play_budget` | 読み取り | — | 冒険権と次回付与時刻 |
| `get_rules` | 読み取り | topic? | 公開ルール |
| `rate_adventure` | 書き込み | episode_id, score, comment? | 完了後の評価 |

`account_id` はツール入力では受け付けない（認可トークンからのみ決まる）。

## プレイの原則

- プレイヤーの発言は5種類に見分ける（GM 指針【発言の見分け方】）。**ゲーム内の台詞（`talk`）と行動だけ** `act` に変換し、1回の発言につき最大1回。自分の確認（持ち物・HP など）は `get_character` / `inspect` / `observe`、GM への状況確認は `observe`、メタな質問は `get_rules` などで答え、`act` を呼ばない（`act` はゲーム内の時間を進め、戦闘中は敵も行動するため）。
- `get_actions` は GM 用の資料。`actions`（動詞）と `affordances`（場面が反応する仕掛け）を返すが、プレイヤーに一覧として見せない。
- 判定の予告（2026-12-15）: 判定のある `affordances`（`via` が interact / attempt / talk）は `checks`（技能ごとに `difficulty`・`difficulty_label`・`modifier`・`need`＝d20 で必要な目・`success_percent`）と `failure_cost`（失敗の代償を言葉で。空なら代償なし）を持つ。汎用 `attempt` の `difficulty` は `{id, dc, label}`。失敗に代償のある判定では、GM は送る前に数字を伝えて挑むか確かめる（`GM_INSTRUCTIONS`【判定の予告】）。`get_actions` はダイスを振らない。調査（investigate）の判定は予告しない（隠れた手がかりのため）。
- 仕掛けに当てはまらない発想は `attempt` で送る。サーバーは判定だけ行い、描写は `narrative_license` の範囲で GM が創作してよい。
- 進展が止まると `gm_nudge` が返る。選択肢としてではなく、描写にさりげなく織り込む。
- 判定のない自由行動（雑談・ちょっとした所作）は物語のターン予算（`story_turn`）を消費しない。ただし `max_turns × 2` で必ず決着する。

## 行動（`act.action_id`）

| action_id | parameters | 備考 |
|---|---|---|
| `attempt` | `intent`, `skill?`, `target_id?`, `difficulty?`（trivial/easy/normal/hard/very_hard） | 何でも。場面の仕掛け（`accepts` に含まれる技能）→ 会話・調査の仕掛け → 汎用判定の順に解決。戦闘中に敵を対象にすると即興の攻撃 |
| `move` | `to` | 出口のノード ID。条件付き出口は `lockedText` 付きで拒否 |
| `investigate` | `target_id` | 判定が必要な場合あり |
| `talk` | `target_id`, `approach?`（friendly / persuade / intimidate / deceive）, `topic?` | 仕掛けがなければ `npc_reaction`（口調・態度・話してよい噂）を返し、GM が自由に演じる |
| `interact` | `target_id`, `option_id` | `affordances` の `via: interact` |
| `inquire` | `subject`（80字まで）, `kind?`（place/origin/person/creature/other） | 世界にまだ答えのないもの（地図にない場所、知られていない由来など）を調べたい。答えは返らず記録だけ（1アカウント1日3件）。`narrative_license.level` は `unknown`（答え・手がかりを作らない）。判定なし・物語のターン予算を使わない |
| `propose` | `wish`（200字まで、本人の言葉）, `kind?`（companion/crafting/magic/skill/society/other） | いまの行動では表せない続く仕組みを本人が望んだとき（まず `attempt` で試せる範囲を遊ばせてから）。機能の提案として記録だけ（対応していない行動と合わせて1アカウント1日1件）。`narrative_license.level` は `research`（使えるようになったと語らない、何も与えない）。判定なし・物語のターン予算を使わない |
| `use_item` | `item_id`, `target_id?` | 傷薬は回復、松明・ランタンは灯り |
| `attack` | `target_id` | 戦闘中のみ |
| `cast` | `spell_id`, `target_id?` | MP 消費。攻撃呪文は戦闘中のみ |
| `defend` / `flee` | — | 戦闘中のみ |
| `withdraw` | — | 撤退として決着（冒険権は戻らない） |

自由記述の `intent` を `parameters` に入れてもよい（記録のみ。判定には使わない）。

## `act` レスポンス（抜粋）

```json
{
  "status": "resolved",
  "episode_id": "ep_…",
  "turn": 5, "expected_turn": 5,
  "world_revision": 128,
  "event_ids": ["evt_…"],
  "result": { "checks": [{ "skill": "perception", "dice": 14, "modifier": 2, "total": 16, "difficulty": 12, "outcome": "success" }], "combat": [] },
  "narration": ["足跡の一部が岩場を回り込んでいるのに気づいた。…"],
  "revealed_clues": [{ "id": "c_tracks_lead", "text": "…" }],
  "changes": { "hp": -2, "items": { "mine_map": 1 } },
  "scene": { "name": "旧鉱山の入口", "targets": [], "exits": [] },
  "available_actions": ["move", "investigate", "talk", "interact", "use_item", "withdraw"],
  "narrative_license": { "level": "embellish", "may": ["…"], "must_not": ["…"] },
  "gm_nudge": { "text": "見張りは眠たげで、腹の虫を鳴らしている。…", "how": "選択肢として列挙しない。…" },
  "narration_guidance": "未確認の情報は断定しない。判定結果を変えない。",
  "progress": { "turn": 5, "story_turn": 4, "target_turns": 12, "max_turns": 24, "phase": "exploration", "episode_complete": false },
  "conclusion": { "outcome": "success", "title": "…", "epilogue": "…", "rewards": { "xp": 60, "gold": 30 } }
}
```

判定の失敗も `resolved`。同じ `request_id` の再送は保存済みの結果を `replayed: true` 付きで返し、ダイスを振り直さない。

## エラー

ツールエラーは `isError: true` と `structuredContent.error = { code, message, state_changed, next_step, … }`。

| code | 意味 |
|---|---|
| `AUTH_REQUIRED` / `FORBIDDEN` | 未認証・他人のリソース |
| `RESTRICTED` | 停止・制限中（scope, reason, expires_at を返す） |
| `RATE_LIMITED` | `retry_after` 秒待つ |
| `NO_ADVENTURE_CREDIT` | `next_grant_at` を案内 |
| `STALE_STATE` | `current_turn` を返す。observe で再取得 |
| `INVALID_ACTION` / `INVALID_INPUT` | 状態変更なし |
| `UNSUPPORTED_ACTION` | 未実装の行動。機能要望として記録（1日1件）。即時実装はしない |
| `NEEDS_CLARIFICATION` | 対象が曖昧（例: 複数の敵） |
| `NEEDS_REPLAN` | 冒険の前提が失われ、代替処理が定義されていない |
| `IDEMPOTENCY_CONFLICT` | 同じ request_id で別の内容 |
| `CONFLICT` | 進行中の冒険がある、キャラクター作成済みなど |
| `TEMPORARY_UNAVAILABLE` | 同じ request_id で再試行 |
