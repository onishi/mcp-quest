# Handoff

最終更新: 2026-11-25（MVP 初期実装セッション）

## このセッションで行ったこと

- M01, M04〜M13 を実装し、自動テストで確認（`npm run ci`: typecheck、LLM 非依存チェック、シナリオ検証、テスト 36 件）。
- M02/M03 はローカル（wrangler dev）で OAuth → MCP 読み書き → 別セッション再開 → 停止の即時反映を `scripts/smoke.ts` で確認。
- シナリオ 3 本（M14 は 5〜10 本が目標）。

## 2026-11-25 追記: 自由行動・誘導の改善（プレイヤーの要望）

Claude で遊んだプレイヤーから「会話もすべて行動に」「できないことがないように」「選択肢を見せすぎず、さりげなく誘導」「一本道にしない」という要望。

- `attempt` 行動（intent + skill + target）と DSL の `accepts`（複数技能で突破できる障害）、`gmHint`、`hints` を追加。
- 汎用判定と `narrative_license`（GM が創作してよい範囲）、自由会話の `npc_reaction`（NPC の口調・公開の噂）。
- `get_actions` は GM 用資料に変更（`affordances`、一覧を見せない指示）。停滞時に `gm_nudge`。
- 判定のない自由行動は物語ターン予算に数えない（`max_turns × 2` の上限あり）。
- 3 シナリオを version 2 に改訂。v1 の進行中エピソードは旧版で継続する。
- 未検証: 実際の Claude がこの指針どおりに振る舞うか（一覧を見せない、会話ごとに act を呼ぶ）。次回プレイで確認する。

## 未検証・未実施（捏造しないこと）

- 実際の Claude / ChatGPT からの接続（公開 URL へのデプロイが必要）。書き込みツールの確認ダイアログ頻度も未計測。
- 人間によるプレイテスト（30 分で楽しめるか）。
- 本番環境（`--env production`）へのデプロイ（KV id はプレースホルダ）。ステージングは https://mcp-quest-game.wagaya.workers.dev にデプロイ済みで、smoke は成功。
- Google OIDC、エッジのレート制限・WAF、Cron（M16）。

## 次の作業候補（優先順）

1. ステージングへデプロイし、Claude のカスタムコネクタで M02 の検証を行い結果を記録する。
2. 人間のプレイテスト（M15）。GM 指針・narration_guidance・行動カタログの分かりやすさを改善する。
3. シナリオを 2〜7 本追加（候補: 王都行きの馬車、夜になると光る古井戸、嘘つきの商人、鐘の鳴らない教会）。
4. 共有世界での事件の一意性（`forbidsFacts` / `unique_world`）の整理。
5. M16: Cron の最小ジョブ（日次履歴の冪等性、feature_requests の集約）。

## 2026-11-28 追記: シナリオ 5 本・ROADMAP 更新

- M14: 「夜になると光る古井戸」（調査/魔法、解決: 封印修復・石の搬出・井戸を塞ぐ）と「嘘つきの商人」（推理/道徳的選択、解決: カスの更生・逮捕・告発、盗賊との対決は交渉・証拠・戦闘）を追加。計 5 本。
- DSL に `goldGte` 条件を追加（所持金が足りないと買えない）。
- ROADMAP.md を現状に更新。
- 未検証: 新シナリオの人間によるプレイ。改修後の GM 指針への Claude の追従。

## 2026-11-29 追記: 本番デプロイ

- 人間の指示で本番（`--env production`）を https://mcp-quest.wagaya.org にデプロイ。本番用 KV `mcp-quest-production-oauth` を作成、`PUBLIC_ORIGIN` とカスタムドメインを設定。
- 確認済み: `/healthz` 200、`/api/world`、OAuth メタデータの issuer が本番ドメイン、未認証 `/mcp` は 401。
- 未実施: 本番 `ADMIN_TOKEN` の設定（招待コード発行に必要）、本番での smoke、実クライアントからの接続。
- ブランチ `deploy-production-custom-domain`（main 未マージ）。

## 2026-12-04 追記: 公開ページの縮小と運営コンソール

- 人間の依頼。ブランチ `admin-console`（main 未マージ・未デプロイ）。
- 公開トップページと `/api/world` から、確定した事実の一覧と出来事の時系列を外し、世界の紹介・世界日・件数・遊び方だけにした（`Kernel.publicSnapshot`）。
- `/console` に読み取り専用の運営コンソールを追加（`Kernel.consoleSnapshot`: 全事実・最新ワールドイベント 100・冒険 50・アカウント・シナリオ在庫・機能要望・監査ログ。rng_seed・エピソード状態・認証 ID は含めない）。
- 保護は Cloudflare Access。Worker も Access JWT を検証し、`ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` 未設定なら 404（`tests/security/console-access.test.ts`）。
- 確認済み: CI（61 件）、wrangler dev で `/`・`/api/world` が概要のみ、Access 未設定の `/console` が 404、テスト世界での描画とエスケープ。
- 未実施: Cloudflare Access アプリの作成（人間）、AUD・チームドメインの設定、ステージング／本番での表示確認。

## 2026-12-04 追記: 運営コンソールの本番化と次のフェーズ

- 人間が Cloudflare Access アプリ（`mcp-quest.wagaya.org/console`）を作成。本番に `ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` を設定してデプロイ。人間がログイン後の表示を確認済み。`/console/*` も Access の対象（未ログインは 302）。
- コンソールをダッシュボード（`/console`、件数と各項目の最新5件）と項目別ページ（`/console/episodes` など7つ）に分割して本番デプロイ。
- `/admin` は Access の対象外で、本番は `ADMIN_TOKEN` 未設定のため常に 401（実質未使用）。
- 次のフェーズ（ROADMAP「v0.1.0 完了までの次の作業」）: 1. プレイ計測をコンソールに追加 → 2. 複数人の再プレイテスト → 3. 運営操作をコンソールへ → 4. smoke の作り直し。次回は 1 から。
- 未対応: ステージングの `WAGAYA_CLIENT_ID` が空（人間からクライアント ID 待ち）。ゴブリンのシナリオの扱いは人間と相談中。

## 2026-12-05 追記: プレイ計測と運営操作

- 人間の指示で、ステージングに Wagaya ID のクライアント ID を設定してデプロイ。同意画面から auth.wagaya.org への転送（client_id・callback・PKCE・state・nonce）を確認。実ログイン → ツール実行は人間の確認待ち。
- フェーズ1-1 プレイ計測: `/console/play` とダッシュボードの要約。Kernel は冒険ごとの開始・完了時刻と行動の時刻だけを返す（`playTimelines`、スキーマ変更なし）。集計は `apps/game/src/play-metrics.ts`（15 分超の間隔は中断）。main 取り込み・ステージング／本番デプロイ済み。ログイン後の表示は人間の確認待ち。
- フェーズ1-3 運営操作: ブランチ `console-operations`（main 未取り込み・未デプロイ）。`/console/accounts/:id` で停止・再開・制限・解除・冒険権返却。理由必須、操作者は `access:<email>`、POST は Access JWT + 同一オリジン検査。Kernel は変更なし（既存の管理操作を World DO の `admin` RPC 経由で呼ぶ）。テスト `tests/security/console-ops.test.ts`（CSRF 拒否、他アカウントの制限解除の拒否、監査記録）。
- 文書更新: README（現状表）、ROADMAP（M03・M13・M15・M17、フェーズ1の進捗表）、docs/operations.md（環境ごとの Secret、コンソールのページと操作、旧管理 API の位置付け、デプロイ手順）。
- 次: `console-operations` の人間レビュー → 取り込み → 本番で操作確認（テスト用アカウントで停止・再開など）。その後フェーズ1-4 smoke の作り直し。フェーズ1-2 の複数人プレイテストは人間が実施。
- 2026-12-05 追記: 人間がレビューし `console-operations` を main に取り込み、ステージング・本番にデプロイ（本番 `98a84d7a`）。確認済み: 本番 `/healthz`・`/api/world` 200、未認証 `/mcp` 401、未ログインの `/console/accounts/:id` GET・POST とも Access へ 302、ステージングの `/console/*` は 404。未確認: ブラウザーでの実操作（フォーム送信、Origin、操作後の戻り）。
- 2026-12-05 追記: 本番で停止操作が「別のサイトからの操作は受け付けません」で拒否された（人間の報告）。原因: ページの `Referrer-Policy: no-referrer` によりブラウザーが同一オリジンのフォーム送信でも `Origin: null` を送り、`Origin` 一致を必須にしていたため。修正: `Sec-Fetch-Site: same-origin` を主に判定し、`Origin` は値があるときだけ照合。コンソールのページは `Referrer-Policy: same-origin`。ブランチ `docs-console-ops-deployed`。
- 2026-12-05 追記: 修正を本番デプロイ（`238e23c3`）。人間が本番コンソールで停止→再開できることを確認。M13 とフェーズ1-3 を完了扱い。次はフェーズ1-4 smoke の作り直し。フェーズ1-2 の複数人プレイテストは人間の作業。

## 2026-12-05 追記: smoke の作り直しと同意画面のエラー

- ブランチ `smoke-rewrite` → 人間の指示で main に取り込み、ステージング（`1dbc5f3c`）・本番（`5ff319c0`）にデプロイ。デプロイ後の smoke はどちらも 33/33（`EXPECT_CLIENT_ID` 付き）。
- フェーズ1-4: `scripts/smoke.ts` を Wagaya ID ゲートウェイ向けに作り直し（33 項目、ゲーム DB に書き込まない）。ステージング・本番とも 33/33 成功。`EXPECT_CLIENT_ID` の誤りで失敗・終了コード 1 になることも確認。
- 人間の報告: 本番で Claude から接続しようとして、同意画面の送信で「フォームの有効期限が切れました。」。直後に smoke で新しい同意 → Wagaya ID 転送が本番で成功することを確認したため、サーバー全体の障害ではない。原因はライブラリの 3 種の拒否（Cookie がない・別セッション／10 分の期限切れ・使用済み）のどれかだが、旧コードは理由を捨てていたため特定できない。
- 対応（認証の変更、人間のレビュー必須）: 拒否理由を `consent rejected: …` としてログに残し、画面にも理由別の説明を出す。同意ボタンを 1 回押したら無効にする（ダブルクリックで 1 回限りの同意を使い切らない）。`tests/security/consent-errors.test.ts`。
- 次: 人間に Claude からの接続をやり直してもらう（未確認）。失敗したら画面の文言と Workers ログの `consent rejected: …` で原因を特定する。フェーズ1-2 の複数人プレイテストは人間の作業。

## 2026-12-05 追記: フェーズ2 の設計案

- ブランチ `phase2-design`（文書のみ、未取り込み）。`docs/phase2-design.md` に、事実が効く仕組み・シナリオの量と質・世界の広がりの設計案と段階計画を置いた。
- 調べて分かったこと: 排他的な結末の事実が両方確定しうる（ゴブリンの移住と討伐）。DSL の条件で世界の事実・本人の既知・NPC との関係を参照できない。事実で開く続編は 0 本。
- 人間と合意（同日）: 最初に決着した結末が正史。ゴブリンは各世界で最初に確定した結末を正史にし、他は superseded（本番適用は 2-3 のデプロイ時に人間の指示で）。在庫数は目安。新地域は宿場町。シナリオは Claude が書き人間が採否。2人目のキャラクターを許可（2-11）。
- 次: 段 2-1（執筆ガイドとシナリオ成績表）と 2-2（入口「鐘の鳴らない教会」、データのみ）。

## 2026-12-06: 段 2-1 執筆ガイドとシナリオ成績表

- 2026-12-06 に `phase2-design` を人間の指示で取り込み・デプロイ（ステージング `c0ceea52`、本番 `f9779f63`、smoke 33/33）。
- ブランチ `scenario-scorecard`（未取り込み）: `docs/scenario-authoring.md`（企画の3行、構成チェックリスト、確かめ方、成績表の読み方と直し方、既存シナリオの型一覧）。`/console/play` のシナリオ別に版・判定（完了 3 件以上、時間 20〜30 分・行動 10〜15 回・撤退率 30% 未満・評価 3.5 以上の目安）・評価のコメントを追加。
- Kernel の変更は `playTimelines` の SELECT に `scenario_version` と `r.comment` を足しただけ（読み取りのみ、コンソール専用）。人間のレビュー対象。
- テスト 78 件成功。
- 次: 2-2 入口シナリオ「鐘の鳴らない教会」（データのみ）。

## 2026-12-06: 段 2-2 入口シナリオ「鐘の鳴らない教会」

- ブランチ `scenario-silent-bell`（`scenario-scorecard` の上に積んだ。どちらも未取り込み）。
- `world/scenarios/silent_bell.json`: 十年鳴らない鐘を収穫祭までに鳴らす。真相は神官アランと鍛冶師ブランの十年の誤解（病の冬に代金を払えず恥じたアランと、仕事を嫌われたと思い込んだブラン）。鐘楼にはメンフクロウの雛。決着: 和解して鳴らす / 代金を肩代わり・持ち出して鳴らす / 舌なしで一打 / 雛の巣立ちを待つ（成功扱い）。戦闘なし。
- 追加データ: アイテム `bell_clapper`、公開事実 `fact_chapel_bell_rings`・`fact_alan_bran_reconciled`・`fact_belfry_owls`（後の続編・NPC 差分の種）。
- テスト: ダイスなしの和解ルート、雛を待つルート、代金の提示条件。ランダム方策シミュレーションも通過。CI 80 件成功。
- 2026-12-06 の「merge, deploy」（2 回目のメッセージ）での `scenario-scorecard` の取り込みは自動モードの権限判定で止まった。人間の再確認待ち。
- 次: 人間の確認後に 2-1・2-2 を取り込み、ステージングで「鐘の鳴らない教会」を 1 回遊ぶ。その後 2-3（事実モデル、Kernel 変更・要レビュー）。

## 2026-12-06: 段 2-3 事実モデル（排他グループと置き換え）

- 同日、人間の指示で `scenario-silent-bell`（2-1・2-2 を含む）を取り込み・デプロイ（ステージング `9c84c747`、本番 `e3b0e085`、smoke 33/33）。
- ブランチ `fact-groups`（未取り込み、**Kernel・DSL 変更のため人間のレビュー必須**）。
  - `FactDef.group`（排他グループ）と `supersedes`。マイグレーション 2: `facts.superseded_by`・`superseded_at`。
  - 決着の `set_fact`: 既に確定 → キャラクターの既知に加えるだけ（世界イベントなし）。同じグループに正史がある／置き換え済み → `personal`（個人の歴史）として既知に加え、`character.personal_history`（participants）を記録。確定時は `supersedes` の事実を `superseded` にし `world.fact_superseded` を記録。
  - 起動時の `reconcileFacts`（冪等）: グループ内で最も早い確定を正史に、他を `personal` に。正史が置き換える事実を `superseded` に。
  - `world_news` は `status = 'established'` のみ。コンソールの事実に状態の日本語表示と「置き換えた事実」列。
  - コンパイラ: 1 つの決着で同じグループの事実を 2 つ立てるとエラー。世界定義の検査（未知・自己・同グループの supersedes）。
  - グループ: goblin_fate（移住・討伐は鉱山のゴブリンを置き換え）、well_fate、kass_fate、tobi_fate、bell_fate。盗賊の撃退は盗賊の存在を置き換える。last_drink の2つの結末は両立するのでグループにしない。
  - 「ゴブリンたちの村」はまだ開始できる（停止は後日談 2-8 と同時に）。
- テスト 87 件成功（`tests/unit/facts.test.ts`: 2人の別結末、同じ結末の再到達、起動時の照合と冪等性、検査）。
- **デプロイ時の注意**: 本番・ステージングの DO 起動時に照合が走り、矛盾する確定事実があれば片方が `personal` になる（本番 DB の変更）。デプロイ前に人間が `/console/facts` で goblin_fate・well_fate・kass_fate・tobi_fate・bell_fate の確定済み事実と確定日時を確認する。
- 次: レビュー → 本番の事実確認 → 取り込み・デプロイ。その後 2-4（DSL 条件 `worldFact` / `knows` / `relationGte`）。

## 2026-12-06: 段 2-4 DSL の事実条件

- 同日、人間の指示で `fact-groups`（2-3）を取り込み・デプロイ（main `6b75363`、ステージング `45c3a889`、本番 `83182739`、smoke 33/33）。起動時の照合が本番の事実に働いた（照合結果は `/console/facts` で人間が確認する）。
- ブランチ `fact-conditions`（未取り込み、**Kernel・DSL 変更のため人間のレビュー必須**）。
  - 条件 `worldFact`（冒険開始時に、シナリオが参照する事実のうち `established` のものを `EpisodeState.worldFacts` に固定）、`knows`（`knowledge` を随時参照）、`relationGte`（関係値を随時参照）。
  - Host に任意の `knows` / `relation`、型 `CondHost`。`worldFactRefs` / `conditionsOf` をコンパイラから公開。
  - コンパイラ: 条件内の事実・NPC の参照検査。これらの条件に頼らずに到達できる success の決着が無いとエラー。
  - DSL の rule version は据え置き（上げると全シナリオの digest が変わり、同じ version で初期化が失敗するため）。語彙の追加のみで既存シナリオに影響なし。
  - スナップショットのない既存の冒険では `worldFact` は偽。
- テスト 93 件成功（`tests/unit/fact-conditions.test.ts`）。
- 次: レビュー → 取り込み・デプロイ。その後 2-5（続編「ゴルドの友の足跡」、データのみ）。

## 2026-12-06: 段 2-5 続編「ゴルドの友の足跡」

- 同日、人間の指示で `fact-conditions`（2-4）を取り込み・デプロイ（main `80d3020`、ステージング `b173271d`、本番 `09f0d08e`、smoke 33/33）。
- ブランチ `scenario-gord-sequel`（未取り込み、データとテストのみ）。
  - `world/scenarios/gord_trail.json`（version 1、drama、戦闘なし、5場面）。`requiresFacts: fact_gord_seeks_friend`（「最後の一杯」の「友の足跡」の結末）。事実で開く最初の続編。
  - 真相: ハロルドは遺跡の墓所の渡し賃の銀貨を持ち出し、返しに行く途中で狼に襲われた。手がかりは宿屋の屋根裏の日記・長老ウェンの記憶・ゴルドの記憶。遺跡の奥の扉は開かない（2-7「丘の上の遺跡の扉」のために残す）。
  - 2-4 の条件を使用: `worldFact: fact_spirit_promise_delivered`（森でゴルドが自分から歩き出す）、`knows: fact_spirit_promise_delivered`（言伝を思い出させる選択肢）、`knows: fact_old_coin_crest`（扉の紋章にすぐ気づく）、`relationGte npc_gord 20`（ゴルドが最初から打ち明ける）。
  - 新しい事実: `fact_harold_coin_returned` / `fact_gord_keeps_coin`（排他グループ `harold_coin`）、`fact_ruin_guardians_grave`（secret、ウェンの話で既知になる）。`fact_gord_seeks_friend` は置き換えない（置き換えると最初の1人しか遊べなくなるため）。
  - シミュレーション: シナリオの `requiresFacts` を立ててから開始し、奇数シードでは `worldFactRefs` も立てて両方の分岐を通す。
- テスト 98 件成功（`tests/unit/gord-trail.test.ts`: 開始条件、日記の道筋で返す、後から形見に残すと個人の歴史、正史と既知による分岐）。
- 未検証: 人間のプレイ。本番で `fact_gord_seeks_friend` が確定しているか（確定していなければ、誰かが「最後の一杯」で「友の足跡」に到達するまで開かない）。
- 次: 取り込み・デプロイ。その後 2-6（NPC・場所の事実差分、Kernel 変更・要レビュー）。

## 2026-12-06: 段 2-6 NPC・場所の事実差分と world_news

- 同日、人間の指示で `scenario-gord-sequel`（2-5）を取り込み・デプロイ（main `2f30d1c`、ステージング `65668dfb`、本番 `c7522f19`、smoke 33/33）。
- ブランチ `fact-variants`（未取り込み、**Kernel 変更のため人間のレビュー必須**）。
  - `NpcDef.variants`（`when` / `publicProfile` / `manner` / `rumors`）、`LocationDef.variants`（`when` / `description`＝変化の一文）。データは `world/initial/eldia-variants.ts`（ヒルダは村の噂の集まる場所として全グループ分、ゴルド・アラン・ブラン・カス・エレナ・トビ・グリク・ロルフ・ウェン・マルタ、場所7か所）。
  - Kernel: 冒険開始時のスナップショットに差分の事実も含める。`openQuestions(s)`（シナリオが立てうる事実と同じグループの事実）を除いて適用。`npcReaction`（`manner`・`profile`・`may_mention` は新しい噂を1回おき）、`inspect` の `public_profile`、`sceneView` の `scene.location_changes`。
  - `world_news`: 初期設定の事実を除き、確定の新しい順に5件、置き換えた公開事実を「（以前は「…」）」で併記。
  - 世界定義の検査: 差分の `when` が未知・秘密の事実ならエラー。
  - GM 指針（`tools.ts`）に `location_changes` と `world_news` の扱いを1行追加。
- テスト 103 件成功（`tests/unit/variants.test.ts`）。
- 次: レビュー → 取り込み・デプロイ。その後 2-7（入口「エレナの禁術」、続編「丘の上の遺跡の扉」、データのみ）。

## 2026-12-06: 段 2-7 入口「エレナの禁術」と続編「丘の上の遺跡の扉」

- 同日、人間の指示で `fact-variants`（2-6）を取り込み・デプロイ（main `8a72da3`、ステージング `32914f41`、本番 `94f97a1f`、smoke 33/33）。
- ブランチ `elena-ruins`（未取り込み）。
  - `world/scenarios/elena_forbidden.json`（version 1、drama、戦闘なし、3場面）。神官アランの依頼で薬屋を調べる。エレナは娘リラの灰咳を救うため、自分の歳月を移す禁術『歳月の移し』を研究している（手がかりで秘密 `fact_elena_forbidden_research` が既知になる）。決着: アランと治療する（`fact_elena_research_burned`）/ 届け出る（`fact_elena_under_watch`）/ 術を手伝う（`fact_elena_gave_years`）。時計「リラの容体」が満ちるとエレナが一人で術を行う（部分的、`fact_elena_gave_years`）。排他グループ `elena_fate`。
  - `world/scenarios/ruins_door.json`（version 1、mixed、4場面、骸骨兵2体）。古井戸の封印が鎮まってから遺跡の奥の扉が光る。扉は紋章の銀貨（所持していれば）・教会の祈り・壁龕の銀貨を盗る（守人が敵対）・力ずく（難易度18）で開く。守人の長に礼を尽くすか、骸骨兵を倒して石板を読む（秘密 `fact_hill_sleeper` が既知になる）。決着: 閉じ直す（`fact_ruins_door_sealed`）/ 開けたままにする（`fact_ruins_door_opened`、v0.3 の古代文明の種）。排他グループ `ruins_door_fate`。`worldFact`（封印石が教会にある / 修復された / 銀貨が返された / 刻み文字）と `knows: fact_old_coin_crest` で場面が変わる。
  - **開始条件 `eligibility.requiresAnyFacts`**（DSL スキーマ・コンパイラの参照検査・Kernel の開始判定、各数行）。2 つ以上を挙げ、どれか 1 つが確定済みなら開始できる。既定値なしの任意項目なので既存シナリオの digest は変わらない（確認済み）。**DSL・Kernel の変更のため人間のレビュー必須**。
  - 差分（`eldia-variants.ts`）: エレナ・リラ・アラン・ヒルダ・ウェン、薬屋・遺跡。
  - シミュレーション: `requiresAnyFacts` のうち 1 つをシードで選んで立てる。
- テスト 112 件成功（`tests/unit/elena-ruins.test.ts`: エレナの 3 つの決着、ruins_door の開始条件 4 通り、祈りと礼の道筋、墓荒らしで守人が敵対、銀貨を持っていれば開く）。ダイスの判定はフラグを直接立てて代用し、判定そのものはシミュレーションに任せた。
- 未検証: 人間のプレイ（特にエレナの選択の重さ、守人との戦闘の難易度）。本番の古井戸の正史（`/console/facts`）。古井戸を塞いだ結末（`fact_well_closed`）が正史の世界では「丘の上の遺跡の扉」は開かない。
- 次: レビュー → 取り込み・デプロイ。その後 2-8（ゴブリンの後日談、`goblin_village` の開始停止）。

## 2026-12-07: 段 2-8 ゴブリンの後日談「鉱山の糸」

- 2026-12-06 の作業の続きで、人間の指示で `elena-ruins`（2-7）を取り込み・デプロイ（main `c006514`、ステージング `68e60a48`、本番 `34041601`、smoke 33/33）。
- ブランチ `goblin-aftermath`（未取り込み、データとテストのみ。Kernel 変更なし）。
  - `world/scenarios/goblin_aftermath.json`（version 1、mixed、6場面、洞窟グモ2体）。`requiresAnyFacts`: `fact_goblins_relocated` / `fact_goblin_truce` / `fact_goblins_driven_out`。家畜を攫う真犯人は竪穴から上がってきた洞窟グモ。移住の世界では森の外れの集落でグリクが手を貸す、休戦の世界では坑口のグリクが手を貸す、討伐の世界では置き去りの子ども「ピク」を助けられる。決着: 竪穴を塞ぐ（`fact_mine_shaft_sealed`）/ 巣を焼く（`fact_mine_nest_burned`）、排他グループ `mine_shaft_fate`。どちらも `fact_mine_depths_danger` を立てる。手がかりで秘密 `fact_goblins_fled_depths` が既知になる。
  - `goblin_village` を version 3 にし、`forbidsFacts` にゴブリンの3つの結末を入れた（設計 §7 の 2）。**正史が立っている世界で進行中の「ゴブリンたちの村」は、次の行動で「状況の変化」（部分的、XP15・金5）で終わる**（既存の仕組み。「嘘つきの商人」と同じ）。
  - 差分: ヒルダ・ブラン・ロルフ・グリク・ミラ、旧鉱山。
- テスト 117 件成功（`tests/unit/goblin-aftermath.test.ts`: 開始の入れ替わり、正史ごとの協力者と道筋）。
- 未検証: 人間のプレイ。別アカウントでの比較（2-8 の検証項目、人間）。本番のゴブリンの正史（`/console/facts`）。
- 人間の要望（2026-12-07）: プレイヤーが数十人いたとき用に、繰り返し遊べて物語に影響しないシナリオがほしい → 2-9 の定型で対応する。
- 次: 取り込み・デプロイ。その後 2-9（定型・繰り返し可、世界の事実を変えない）。

## 2026-12-07: 段 2-9 繰り返し遊べる定型「護衛依頼」

- 同日、人間の指示で `goblin-aftermath`（2-8）を取り込み・デプロイ（main `f97a125`、ステージング `4dba4273`、本番 `ca53af58`、smoke 33/33）。
- 人間の要望: プレイヤーが数十人いたとき用に、繰り返し遊べて物語に影響しないシナリオ。
- ブランチ `repeatable-escort`（未取り込み）。
  - 定型3本（`uniqueness: repeatable`、version 1、difficulty 1、9/16 ターン、報酬 XP25・金15、遅れての到着は XP15・金8）。同じ骨組み（ギルドで依頼 → 道中 → 障害 → 目的地）を scratchpad の生成スクリプトで書き分けた。
    - `escort_herbs` 峠の薬草商（森狼2体。火で脅す / 回り道 / 戦う）
    - `escort_pilgrim` 丘の祠への巡礼（流された橋と鬼火。背負って渡る / 浅瀬 / 鬼火を払う）
    - `escort_wagon` 街道の荷馬車（通行料をせびる流れ者2人。言いくるめる / 牧草地 / 戦う。「街道の盗賊の一味」とは別人にして、盗賊撃退の正史と矛盾しない）
  - 依頼人は世界に登録しない名前だけの人物（ヨハン、マグダ、テオ）。依存なし。
  - **コンパイラ**: `repeatable` のシナリオが `worldEffects` を持つとエラー。既存シナリオの digest は変わらない。人間のレビュー対象。
  - 冒険権は通常どおり消費する（繰り返しでも1日の上限は同じ）。
  - 地域ファイルの分割は、新地域を足す 2-10 で行う（分割だけ先にやる利点が薄いため）。
- テスト 122 件成功（`tests/unit/escort.test.ts`: 同じキャラクターで繰り返し遊べ、事実が変わらない。コンパイラが拒否する）。
- 未検証: 人間のプレイ。毎回同じ文章になるため、繰り返したときに飽きるかどうか（成績表で見る。必要なら変種を足す・パラメータ化を検討）。
- 次: レビュー → 取り込み・デプロイ。その後 2-10（宿場町と地域ファイルの分割）。

## 2026-12-07: 段 2-10 地域ファイルの分割と宿場町ヴァイデ

- 同日、人間の指示で `repeatable-escort`（2-9）を取り込み・デプロイ（main `91b848a`、ステージング `15f51cf7`、本番 `1ff7cd55`、smoke 33/33）。
- ブランチ `region-crossroads`（未取り込み。Kernel・DSL の変更なし）。
  - 地域ファイルの分割: `world/initial/riefen.ts`（リーフェンの場所・NPC・事実）、`world/initial/weide.ts`（ヴァイデ）。`eldia.ts` は世界共通（品・魔物・呪文・種族・職業）と、地域の連結（リーフェンが先。既存の並びは変わらない）。`eldia-variants.ts` は `riefen-variants.ts` に改名。
  - 宿場町ヴァイデ: 場所6（町・渡し・ギルド支部・旅籠・問屋通り・厩）、NPC6（監察官ファイト、御者オスカー、旅籠の女将イネス＝ヒルダの姉、渡し守グレータ、問屋の組合長ウルリヒ、伝令ネーレ）。ウルリヒの秘密（盗賊に見逃し料を払っていた）は 2-10b 用の種。
  - 冒険 `weide_road`「ヴァイデへの郵便馬車」（version 1、入口、誰でも開始）。マルタの報告書を本部の監察官に届ける。街道は `fact_highway_bandits_driven` が正史なら焼け跡で素通り、そうでなければ盗賊の柵（戦う / 通行料15金 / 脅す・言いくるめる / 林の轍で迂回）。渡しは待つ（確実・遅れる）/ 綱を引く / 上流の浅瀬。監察官に『残す理由』を3つ示すと支部を残せる（報告書、オスカーの証言、監察官の出身に気づいて話す、説得、村の正史ごとの実績: 古井戸・ゴブリン・鐘・盗賊・トビ）。出張所になる条件はいつでも呑める。期日の時計が満ちると出張所で決着。
  - 事実: `fact_weide_road_open`（どの決着でも）、`fact_riefen_branch_kept` / `fact_riefen_branch_annexed`（排他グループ `riefen_branch_fate`）。差分: マルタ・ヒルダ、ギルド・街道。
  - ヴァイデを `fact_highway_bandits_driven` だけで開かなかった理由: 「嘘つきの商人」は世界で一度で、改心以外の結末が正史になると盗賊撃退が永久に立たない。
  - 新アイテム `branch_report`（リーフェン支部の報告書）。
- テスト 127 件成功（`tests/unit/weide-road.test.ts`: 地域の連結、盗賊撃退の世界で判定なしに支部を残す経路、盗賊のいる世界で通行料と出張所の経路、遊んでいる間はマルタの差分を出さない）。
- 未検証: 人間のプレイ。期日の時計（7）が厳しすぎないか。キャラクターの居場所は冒険の外では動かない（ヴァイデに「いる」状態はない）。
- 次: 取り込み・デプロイ。その後 2-10b（ヴァイデの入口2本と続編1本、`fact_weide_road_open` で開く）。

## 2026-12-07: 段 2-10b ヴァイデの入口2本

- 同日、人間の指示で `region-crossroads`（2-10）を取り込み・デプロイ（main `3c2ffe7`、ステージング `b4110857`、本番 `a018403a`、smoke 33/33）。
- ブランチ `weide-entries`（未取り込み。データとテストのみ、Kernel・DSL の変更なし）。続編は 2-10c に分けた。
  - `weide_ledger`「問屋の裏帳簿」（investigation、戦闘なし、`requiresFacts: fact_weide_road_open`）。組合長ウルリヒ（NPC の秘密）が盗賊に見逃し料を払い、組合の荷だけ通してもらっていた。荷を失った行商人イーダ（名前だけの人物）が包丁を持ち出している。証拠3系統（黒い帳面: 忍ぶ・言いくるめる・細工道具 / 伝令ネーレの包み / 渡し守グレータの目撃）のうち2つと「組合の荷だけ無事」で真相（秘密 `fact_ulrich_paid_bandits` を既知に）。盗賊撃退が正史なら受け取りの男はおらず、支払いは止まっている。決着: 公に暴く / 償わせて小さな行商人の部を作らせる / 口止め料30金（排他グループ `ulrich_fate`）。イーダの我慢の時計が満ちると刃傷沙汰（部分的）。
  - `weide_bridge`「抜かれる杭」（drama、戦闘なし、初心者向け）。測量の杭を抜いていたのは渡し守グレータ。四十年前に同じ場所の木の橋が崩れて夫ハンスが死んだ（川底が泥）。決着: 橋を上流の一枚岩の浅瀬へ移す（判定なしの道あり）/ 説得で橋を見送り渡しを残す / グレータを寄り合いに突き出す（排他グループ `weide_bridge_fate`）。
  - 差分 `world/initial/weide-variants.ts`（イネス・ウルリヒ・グレータ・ネーレ、問屋通り・渡し）。`world/index.ts` で地域ごとの差分をまとめる。
- テスト 134 件成功（`tests/unit/weide-entries.test.ts`: 開始条件、判定なしの経路、盗賊の正史による違い、突き出す決着）。
- 未検証: 人間のプレイ。「口止め料」の決着の報酬（XP30、金30は場面内の受け取り）が釣り合っているか。
- 次: 取り込み・デプロイ。その後 2-10c（ヴァイデの続編）か 2-11（2人目のキャラクター、Kernel・人間のレビュー）。

## 2026-12-08: 段 2-10c ヴァイデの後日談「増水の夜」

- 人間の指示で `weide-entries`（2-10b）を取り込み・デプロイ（main `78d5663`、ステージング `231533f5`、本番 `78a8fbbd`、smoke 33/33）。
- ブランチ `weide-flood`（未取り込み。データとテストのみ）。
  - `weide_flood`「増水の夜」（mixed、戦闘なし、3場面）。`requiresAnyFacts`: `fact_weide_bridge_at_ford` / `fact_weide_ferry_kept` / `fact_greta_left_ferry`。中洲に取り残された郵便馬車（オスカー、母子＝名前だけ、二頭の馬）を水位の時計（6）が満ちる前に助ける。
  - 正史で岸が変わる: 渡しが続く世界（浅瀬の橋・渡しを残した）ではグレータと舟を出す（判定なし）。渡しをやめた世界では説得でもう一度だけ出してもらう（判定なし）。浅瀬の橋の世界では礎石を飛び石にできる（判定）。どの世界でも綱を結んで泳ぐ道（判定）。
  - 決着: 馬も助けて戻る（`fact_weide_flood_all_saved`）/ 馬を諦める（`fact_weide_flood_coach_lost`）、排他グループ `weide_flood_fate`。どちらも `fact_weide_road_open` と矛盾しない（馬車便は再開する）。
  - 差分: イネス・オスカー・ヒルダ（リーフェン側にも届く噂）。
- テスト 139 件成功（`tests/unit/weide-flood.test.ts`: 開始条件、正史ごとの渡り方、2つの決着）。
- 未検証: 人間のプレイ。水位の時計の厳しさ。
- 次: 取り込み・デプロイ。フェーズ2 の段で残るのは 2-11（1アカウントで2人目のキャラクター、Kernel・人間のレビュー）。

## 2026-12-08: 段 2-11 1アカウントで2人目のキャラクター（Kernel・人間のレビュー待ち）

- 人間の指示で `weide-flood`（2-10c）を取り込み・デプロイ（main `903bfcc`、ステージング `6ef23c5b`、本番 `367bcfc7`、smoke 33/33）。
- ブランチ `second-character`（未取り込み。**Kernel の変更のため人間のレビューが必要**。DB スキーマの変更なし）。
  - `packages/kernel/src/kernel.ts`: `MAX_CHARACTERS_PER_ACCOUNT = 2`。2人目はアカウントで `completed` の冒険が1つ以上あるときだけ作れる（撤退も数える）。超過・条件未満は `CONFLICT`。
  - 同時に進行できる冒険はアカウントで1つ（`accountOpenEpisode`、中断中を含む）。別のキャラクターで始めようとすると `CONFLICT`（`details.character_id` に進行中のキャラクター）。`get_adventures` は `active_character_id` と案内を返す。
  - `resume_game` の省略時は、進行中の冒険があるキャラクター → 最後に冒険を始めたキャラクター → 最初に作ったキャラクター。`other_characters` を返す。`list_characters` は作成順。
  - `packages/kernel/src/tools.ts`: `create_character`・`resume_game` の説明と GM 指針に1行（切り替えと共有の説明）。
  - 冒険権はもともとアカウント単位。`unique_per_character` のシナリオは2人目で遊び直せる。正史（排他グループ）と `scenarioDecidedByWorld` は世界単位なので、遊び直しで世界の事実は変わらない。
- テスト 143 件成功（`tests/unit/second-character.test.ts`: 作成条件と上限、同時進行と冒険権の共有、既定のキャラクターと切り替え、遊び直し、他アカウントのキャラクターを使えない）。
- `spec.md` の「MVPの既定案：1アカウント1キャラクター」は人間の正本なので変更していない。採用するなら人間が更新する。
- 未検証: 実際の GM（Claude）が `other_characters` を見て切り替えを案内するか。2人目の作成条件（冒険を1つ終えてから）が妥当か。
- 次: 人間のレビュー後に取り込み・デプロイ。フェーズ2 の段はこれで一巡。

## 2026-12-09: 設計 §4 C2 続編の到達可能性の機械検査

- 人間の指示で `second-character`（2-11）を取り込み・デプロイ（main `82f5352`、ステージング `814d679b`、本番 `53e30222`、smoke 33/33）。フェーズ2 の段 2-0〜2-11 はすべて本番反映。
- ブランチ `fact-reachability`（未取り込み。CI のスクリプトとテストのみ。Kernel・DSL・データの変更なし）。
  - `scripts/fact-reachability.ts`: 初期の事実と、開始できるシナリオの決着（`set_fact`）が立てる事実から不動点を求める。`requiresFacts`・`requiresAnyFacts` が満たせないシナリオ（続編の続編も含む）を返す。`forbidsFacts`・排他グループ・レベルは無視（どの世界でも開かないものだけを見つける）。
  - `npm run check:scenarios` で、開始できないシナリオは失敗、正史になりえない事実への `worldFact` 条件・NPC/場所の差分は警告。
  - 現在の17本はすべて開始できる。
- 見つかった問題（未修正・人間の判断待ち）: `fact_tobi_lost`（「トビは行方不明のまま」、排他グループ `tobi_fate`）を立てる結末がない。エレナ・ヒルダの差分（`riefen-variants.ts`）は表示されない。「消えた薬草採り」の時間切れ（`r_timeout`）で立てると、最初の1人の時間切れが正史になり、その世界ではトビの救出が誰にもできなくなる。選択肢: (a) 差分を消す、(b) 時間切れで立てる、(c) そのままにする（警告が残る）。
- テスト 145 件成功（`tests/unit/fact-reachability.test.ts`: 出荷中の世界で全シナリオ開始可、開始条件の事実を誰も立てない続編とその先の続編・差分を検出）。
- 次: 取り込み・デプロイ（スクリプトのみなので Worker の挙動は変わらない）。`fact_tobi_lost` の扱いを決める。その次の候補は C2 の残り（方策シミュレーションで目標行動数内に決着する割合）か、人間のプレイテストの結果を見た調整。

## 2026-12-09: 設計 §4 C2 の残り — ランダム方策の参考値と、敵のいない戦闘の修正

- 人間の指示で `fact-reachability` を取り込み・デプロイ（main `3653ab9`、ステージング `f6ea31a6`、本番 `9f309c09`、smoke 33/33）。`fact_tobi_lost` の扱い（差分を消す / 時間切れで立てる / そのまま）は未回答のため、そのまま（警告が残る）。
- ブランチ `sim-report`（未取り込み。**DSL 実行器の変更を含むため人間のレビュー**）。
  - `tests/simulation/play.ts`: ランダム方策の1回分を `random-play.test.ts` から切り出し、テストとレポートで共有。結末の ID と物語ターン（判定なしの自由行動を除く）を返す。不変条件「攻撃が出るなら対象がいる」を追加。
  - `npm run sim:report`（`tests/simulation/report.ts`、CI では実行しない）: シナリオごとに中央値の物語ターン、作者の決着・目標ターン内・時間切れ・戦闘不能の割合、多い結末。古い `tests/simulation/stats.ts`（続編の前提事実を立てず、続編で失敗していた）を置き換えた。
  - 不具合の修正 `packages/scenario-dsl/src/interpreter.ts`: `start_combat` が撃破済みの敵しか指定していないときも `combat.active = true` にしていた。敵のいない戦闘になり、`attack` の対象が空、勝って終わることもない（防御・逃走・撤退しか残らない）。「丘の上の遺跡の扉」で骨の番人を倒したあとに墓を荒らすと起きる（seed 169 の warrior）。残る敵がいるときだけ戦闘を始めるように直した。シナリオの digest は変わらない。
  - すでにこの状態にある進行中の冒険は自動では直らない（逃走か撤退で抜けられる）。本番にそういう冒険があるかは調べていない（本番DBの確認は人間の指示が必要）。
- 最初の参考値（200回ずつ）: 時間切れ 45〜88%、作者の決着 1〜38%、目標ターン内 0〜16%。人のプレイの予測ではない。「最後の一杯」「嘘つきの商人」「古井戸」は作者の決着が多く、「消えた薬草採り」「エレナの禁術」「裏帳簿」は1〜2%（ランダムには届きにくい推理型）。
- テスト 147 件成功（`tests/unit/combat-restart.test.ts`）。
- 次: 人間のレビュー後に取り込み・デプロイ。`fact_tobi_lost` の扱いを決める。

## 2026-12-09: 敵のいない戦闘で止まった冒険の救済

- 人間の指示で `sim-report` を取り込み・デプロイ（main `ce4f235`、ステージング `df8717cb`、本番 `67247f5f`、smoke 33/33）。
- ブランチ `heal-empty-combat`（未取り込み。**Kernel の変更のため人間のレビュー**。DB スキーマ・データの変更なし）。
  - `packages/kernel/src/kernel.ts`: 冒険の状態の読み込み6か所を `parseEpisodeState` にまとめた。`combat.active` なのに敵がいない状態（2026-12-09 の DSL 修正より前に保存されたもの）は戦闘外として読む。observe / get_actions / inspect / resume_game は戦闘外の表示になり、次の act で直った状態を保存する。
  - 本番にこの状態の冒険があるかは調べていない（本番DBの確認は人間の指示が必要）。なくても害はない。
- テスト 148 件成功（`tests/unit/combat-restart.test.ts` に、保存済みの壊れた状態から移動・調査ができ、保存し直される検査）。
- 次: 人間のレビュー後に取り込み・デプロイ。`fact_tobi_lost` の扱い（未回答）。

## 2026-12-09: 段 2-12 ヴァイデの定型の護衛依頼3本

- 人間の指示で `heal-empty-combat` を取り込み・デプロイ（main `d2042f4`、ステージング `1c6d3693`、本番 `824b07bc`、smoke 33/33）。
- 公開ページに世界の正史（world_news）を出す案は見送った。`/api/world` と `/` は「概要のみ、事実を出さない」ことを `tests/security/leaks.test.ts` と smoke が固定しており、変えるなら人間の判断（spec §9 の公開同意の方針）が要る。
- ブランチ `weide-jobs`（未取り込み。データとテストのみ。Kernel・DSL の変更なし）。
  - 護衛の骨組み（2-9 と同じ。ギルド → 道中 → 障害 → 目的地、遅れの時計5）をヴァイデに移した3本。依頼はヴァイデ支部の受付係ロッテ（シナリオ内だけの人物、世界の NPC ではない）。`requiresFacts: fact_weide_road_open`、`repeatable`、`worldEffects` なし。
  - `weide_job_peddler` 堤の小間物売り（大ネズミ ×2）、`weide_job_courier` 夕暮れの早馬（迷いの鬼火 ×2）、`weide_job_horses` 替え馬の引き渡し（森狼 ×2）。
  - 正史で変わる人物・場所（グレータと渡し、ウルリヒ、監察官、街道の盗賊）は使わず、どの世界でも矛盾しないようにした。
- シナリオ 20 本。テスト 152 件成功（`tests/unit/weide-jobs.test.ts`: 開く前は不可、開いたあとに同じキャラで繰り返せる、事実が変わらない）。
- 未検証: 人間のプレイ。
- 次: 取り込み・デプロイ。`fact_tobi_lost` の扱い（未回答）。

## 2026-12-09: フェーズ3（v0.3.0）設計案

- 人間の指示で `weide-jobs`（2-12）を取り込み・デプロイ（main `ddec954`、ステージング `fa27676b`、本番 `203d707e`、smoke 33/33）。
- フェーズ2 の段（2-0〜2-12）と設計 §4 C2 はすべて本番反映。データだけで足せる在庫は設計の目標（入口8・続編4・後日談2・定型1型）を超えた。
- ブランチ `phase3-design`（文書のみ）: `docs/phase3-design.md`。v0.3.0 の判定（日次の再実行で重複なし・LLM 停止中もプレイ可・第三者が読める）を、LLM を使わない段（3-1 日次の器、3-2 定型の世界報告、3-3 公開ページ）から満たし、LLM は 3-5（ゲートウェイと予算）・3-6（新聞の編集）で初めて入れる。
- 3-1 以降はインフラ（`apps/evolution`、Cron、Workflow、保存先）・Kernel・公開方針・Secrets の変更で、すべて人間のレビューが必要。§6 の5項目（公開ページに正史を出す範囲、冒険録の同意の形、LLM の提供元と予算、インフラの追加、世界日の速さ）が決まるまで実装しない。
- 未決のまま: `fact_tobi_lost` の扱い。
- 次: §6 の決定。決まれば 3-1 から。人間の作業（新シナリオのプレイ、`/console/facts`、別アカウントでの比較）は引き続き未実施。

## 2026-12-10: フェーズ3 方針合意と 3-1 日次の器

- 人間の指示で `phase3-design` を取り込み（main `2f70b55`、文書のみでデプロイなし）。
- 人間の決定（`docs/phase3-design.md` §7）: 公開ページの出来事は最小（事実の本文だけ）、冒険者名は伏せる、LLM は外部 API の Gemini、日次処理の作りは任せる、世界日は 1:1 のまま。冒険録の同意の単位は未決（3-4 で「冒険ごと・既定は非公開」を案として確認する）。
- ブランチ `daily-runs`（未取り込み。**インフラ・Kernel の変更のため人間のレビュー**）。実装判断は設計 §8。
  - Kernel: マイグレーション 3 `daily_runs`。`dailyPendingDays(maxDays=7)`（最初のイベント以降・7日以内の、終わった世界日でスナップショット未完了の日）と `dailySnapshot(day)`（今日・未来・不正な日付は拒否。完了済みなら最初の結果を返し何も書かない。記録するのはイベントの seq 範囲と件数、その日に確定した公開の事実の件数だけ）。`util.ts` に `addDays`・`isWorldDay`。
  - game: `DailyGate`（`WorkerEntrypoint`、`apps/game/src/daily-gate.ts`）を export。World DO に `dailyPendingDays`・`dailySnapshot`。HTTP の経路は足していない。
  - `apps/evolution`: Cron `0 19 * * *`、service binding `GAME` → `DailyGate`（本番は `mcp-quest-game-production`）。`runDaily` は未処理日を古い順に処理し、失敗した日は残して次へ進む。fetch は 404。Secret・LLM なし。Workflow は 3-5 まで入れない。
  - `scripts/check-llm-free.mjs`: game の wrangler に `triggers` を置かない、evolution の game への service binding は `entrypoint: "DailyGate"` 必須、evolution に Durable Object を直接バインドしない。わざと外して失敗することを確認した。
- テスト 158 件成功（`tests/unit/daily-runs.test.ts`: 一度だけ記録・再実行で何も変わらない、公開の事実だけ数える、今日・未来・不正な日付の拒否、失敗日は残り後日の日は進む、7日まで、プレイ・冒険権に影響しない）。
- ローカル確認: `wrangler dev`（2つの設定）で `/__scheduled` を2回実行。1回目 `snapshot 2026-12-08 done`、2回目 `0 done`。evolution の `/` は 404。
- 未実施: evolution Worker のデプロイ（ステージング・本番とも）。コンソールに日次の結果を出す表示。
- 次: レビュー後に取り込み。デプロイは game → evolution の順（`docs/operations.md`「日次処理」）。その次は 3-2（定型の世界報告）。

## 2026-12-10: 3-1 のデプロイと 3-2 定型の世界報告

- 人間の指示で `daily-runs`（3-1）を取り込み・デプロイ。main `c67a2e7`。game: ステージング `e90156c2`・本番 `e7bdaf2f`。evolution（初回）: ステージング `17739fd4`・本番 `e1f881f6`（Cron `0 19 * * *`、`GAME` → `mcp-quest-game(-production)#DailyGate`）。smoke 33/33（両方）。evolution の workers.dev は 404。
- 最初の Cron 実行は 2026-12-11 04:00 JST。デプロイ先での実行結果はまだ確認していない（evolution のログか、3-2 取り込み後の `/console/daily` で確認する）。
- ブランチ `daily-report`（未取り込み。**Kernel の変更のため人間のレビュー**。マイグレーションなし）。判断は設計 §9。
  - Kernel `dailyReport(day)`: その世界日に確定した公開の正史（初期設定を除く）を確定順に、置き換えた以前の事実と根拠イベント ID つきで。同じ日に置き換えられた事実は「以前は」にだけ出す。素材なしは「静かな一日だった。」。完了済みは最初の結果を返す（のちの正史の変化で書き換えない）。`DAILY_JOBS = ["snapshot", "report"]`、未処理日は両方が完了するまで残る。
  - game: World DO `dailyReport`、`DailyGate.report`。運営コンソールに「日次処理」（`/console/daily`、最新30件、要約と失敗理由をエスケープして表示）。
  - evolution: `runDaily` が日ごとに snapshot → report。
- テスト 161 件成功（`tests/unit/daily-runs.test.ts` に報告の中身・秘密とプレイヤー名が入らない・静かな日・最初の報告が残る・両方の完了まで未処理、`tests/security/console-pages.test.ts` に日次処理の画面）。ローカルで2つの Worker を起動し Cron を2回（1回目 `snapshot/report 2026-12-09 done quiet`、2回目 `0 done`）。
- 次: レビュー後に取り込み・デプロイ（game → evolution）。その後 3-3（公開ページ。§7-1 に従い事実の本文だけ。leaks テストと smoke の範囲を変える）。

## 2026-12-10: 3-2 のデプロイと 3-3 公開ページ「最近の出来事」

- 人間の指示で `daily-report`（3-2）を取り込み・デプロイ。main `843876e`。game: ステージング `1e148d80`・本番 `fa367e76`。evolution: ステージング `12e344eb`・本番 `81b9660c`。smoke 33/33（両方）。
- ブランチ `public-events`（未取り込み。公開範囲の変更なので人間のレビュー）。判断は設計 §10。
  - Kernel `publicSnapshot().events`（`publicEvents`）: 完了した日次の世界報告の項目の本文を新しい順に最大10件。日付・地域・以前の状態・ID・プレイヤーは出さない。
  - `/` に「最近の出来事」（出来事がなければ節ごと出さない）。`/api/world` にキー `events`。
  - smoke: `/api/world` のキーを `events,stats,world` に、`events` が文字列の配列であること（34 項目）。**この smoke は新しい版にだけ通る**ので、デプロイしてから実行する。
- テスト 163 件成功（`tests/security/leaks.test.ts` を書き直し、`tests/security/public-page.test.ts` を追加）。
- 未確認: 本番の最初の Cron（2026-12-11 04:00 JST）が動いたか（`/console/daily` で確認できる）。
- 次: レビュー後に取り込み・デプロイ（game だけ。evolution は変更なし）。その後 3-4（冒険録。同意の単位を確認してから）か 3-5（Gemini のゲートウェイと予算）。

## 2026-12-10: 3-3 のデプロイと 3-5 LLM ゲートウェイ

- 人間の指示で `public-events`（3-3）を取り込み・デプロイ（game のみ）。main `1fb3754`。ステージング `f3c2f5df`・本番 `aa907178`。smoke: 本番 34/34。ステージングはデプロイ直後の1回目が 31/34（`/` と `/api/world` が旧版を返した。反映待ち）、再実行で 34/34。
- 人間の確認（スクリーンショット）: 本番 `/console/daily` は 0 件。最初の Cron（2026-12-11 04:00 JST）の前なので想定どおり。
- ブランチ `llm-gateway`（未取り込み。**インフラ（evolution の DO とマイグレーション）・Secrets の扱いのため人間のレビュー**）。判断は設計 §11。
  - `apps/evolution/src/gateway.ts`（Gemini、`fetch`、キーはヘッダー、60 秒）、`ledger.ts`（予約・精算・世界日ごとの上限・(runId, step) は一度だけ）、`ledger-do.ts`（`EvolutionLedger`）。`index.ts` に `gatewayConfig`・`ledgerOf`。まだどのジョブも呼ばない。
  - wrangler: vars `GEMINI_MODEL=""`・`LLM_DAILY_TOKEN_BUDGET="0"`、DO `LEDGER`、migration v1。キーは Secret（未設定）。
  - `check:llm-free`: evolution は自分の DO だけ（`WorldDO`・`script_name` 禁止）、Runtime から evolution の import 禁止。
- テスト 170 件成功（`tests/unit/llm-gateway.test.ts`: 無効時は通信なし、キーは URL に出ない、同じ手順は一度だけ、予算超過は通信前に拒否、04:00 で予算が戻る、失敗の記録にプロンプト・キーがない、タイムアウト）。ローカルで evolution（DO つき）と game を起動し Cron を実行（`0 done`）。
- 人間が `GEMINI_API_KEY` を本番・ステージングに設定（名前だけ `wrangler secret list` で確認）。モデル `gemini-3.8-flash`（ドキュメント上の最新 Flash。12/31 まで導入価格）、予算 10,000 トークン/世界日に決定し、wrangler の vars に設定。
- 実際の Gemini への接続は未確認（3-6 まで呼ぶジョブがない）。
- 次: レビュー後に取り込み・デプロイ（evolution のみ。DO のマイグレーションが入る）。人間が `GEMINI_API_KEY` を設定し、モデルと予算を決めたら 3-6（新聞の編集）。3-4（冒険録）は同意の単位の確認待ち。

## 2026-12-10: 3-5 のデプロイと 3-6 新聞

- 人間が `GEMINI_API_KEY` を本番・ステージングの evolution に設定。モデル `gemini-3.8-flash`、予算 10,000 トークン/世界日を人間が承認。`llm-gateway` を取り込み・デプロイ（evolution のみ）。main `00b0f09`。evolution ステージング `b8c7b688`・本番 `aa9833d8`。smoke 34/34（両方）。
- ブランチ `daily-news`（未取り込み。**Kernel・evolution の変更のため人間のレビュー**）。判断は設計 §12。
  - Kernel: `DAILY_JOBS` に `news`。`dailyNews(day, draft)`（報告の完了が前提、冪等、下書きを `newsViolations` で検査して採用か定型版）。報告に `world_name` を追加。
  - game: World DO `dailyNews`、`DailyGate.news`（下書きは text 4,000 字・model 64 字・reason 120 字に切って渡す）。コンソールの日次処理に「新聞」の行。
  - evolution: `news.ts`（プロンプトと `draftNews`。最新の日だけ LLM）、`runDaily` に news の手順（編集の失敗は理由にして続行）、`index.ts` で Gemini の設定と台帳をつなぐ。
- テスト 176 件成功（`tests/unit/daily-news.test.ts`: 採用と冪等、秘密・他の人名・プレイヤー名・表示名・URL・長さで定型版、下書きなし・静かな日、プロンプトに報告の文だけ、最新の日だけ LLM・再実行で呼ばない、LLM の失敗で日が止まらない）。ローカルで2つの Worker を起動し Cron（過去の日に news だけが追加され `fixed (quiet day)`）。
- **デプロイすると**: 既存の日（snapshot・report 済み）にも news が足りないので、次の Cron で7日以内の日に定型版の新聞が付く（LLM は最新の日だけ）。
- 未確認: 実際の Gemini の応答（素材のある日がまだない。静かな日は呼ばない）。最初に呼ばれるのは、正史が立った日の翌朝。
- 次: レビュー後に取り込み・デプロイ（game → evolution）。何日分か新聞を読み、公開するかを人間が決める。3-4（冒険録）は同意の単位の確認待ち。

## 2026-12-11: 3-4 冒険録

- 人間の決定（2026-12-10）: 冒険録は匿名で公開（「ある冒険者が…」）。同意は取らない。
- ブランチ `adventure-log`（**`daily-news` の上に積んでいる**。未取り込み。公開方針・Kernel の変更のため人間のレビュー）。判断は設計 §13。
  - Kernel: `DAILY_JOBS` に `adventures`。`dailyAdventures(day)`（終わった日だけ、冪等、撤退と repeatable を除く、名前・epilogue・要約なし）。`publicSnapshot().adventures`（新しい順で最大10行）。
  - game: World DO・`DailyGate.adventures`、公開ページに「冒険録」の欄、コンソールに「冒険録」の行。evolution: `runDaily` が news のあとに adventures。
- テスト 179 件成功（`tests/unit/adventure-log.test.ts`、`tests/security/leaks.test.ts` に冒険録の漏れ検査、`tests/security/public-page.test.ts`）。ローカルで2つの Worker を起動し Cron（過去の日に `adventures ... done 0`）。
- 次: レビュー後に `daily-news` と一緒に取り込み・デプロイ（game → evolution）。

## 2026-12-11: 3-6・3-4 のデプロイ

- 人間の指示で `adventure-log`（`daily-news` を含む）を取り込み・デプロイ。main `377ee41`。game ステージング `8f87a108`・本番 `745bebd0`、evolution ステージング `d778ddaf`・本番 `6b33c83d`。
- 1回目の `git push` と最初のデプロイの試みは、通信が切れていて何も出力されず、smoke も 0/10 だった（ネットワーク断）。復旧後に push・デプロイし直した。
- smoke: `/api/world` のキーに `adventures` が増えたのに smoke を直し忘れ、33/34。ブランチ `smoke-adventures` で smoke を直し（35 項目。冒険録が文字列で「ある冒険者が」で始まることも確認）、両環境 35/35。
- 今朝（12-11 04:00 JST）の本番 Cron は動いた: 公開ページの「最近の出来事」に6件（完了した report の run からしか出ない）。冒険録と新聞は、デプロイが今朝の実行より後なので、明朝の Cron から付く（その時点で直近7日分の news・adventures が埋まる。LLM は最新の日だけ）。
- 人間の決定: `fact_tobi_lost` は推奨どおり (a) 届かない描写の分岐を削除する。
- ブランチ `drop-tobi-lost`: `world/initial/riefen-variants.ts` から `fact_tobi_lost` の描写の分岐2件（ヒルダの噂、エレナの口調）を削除。`check:scenarios` の警告2件が消えた。事実の定義（`riefen.ts`）は残す（`tobi_fate` の組と、到達しない事実の検査テストの例として使っている）。シナリオではないので version は変えない。

## 2026-12-12: 出来事を日ごとに1行

- 人間の決定（2026-12-11）: 公開ページの出来事は粒度を粗く。新聞の見出しを使う。判断は設計 §14。
- ブランチ `coarse-events`（`drop-tobi-lost` の上。未取り込み）: Kernel `publicEvents` を日ごとの1行に。`newsHeadline`（1行目、記号を外して4〜40字）。テスト 181 件成功（`tests/unit/daily-news.test.ts` に2件）。
- 次: 取り込み・デプロイ（game のみ）。翌朝の Cron 後に、公開ページの見出しと `/console/daily` の新聞・冒険録・LLM の使用量を確認する。
- 人間の指示で `drop-tobi-lost`・`coarse-events` を取り込み・デプロイ（game のみ）。main `8893013`。game ステージング `59f49c45`・本番 `c093bf0c`。smoke 35/35（両方）。
- 本番の公開ページ（デプロイ直後）: 出来事4行。最新の日は Gemini の見出し「郵便馬車の再開とリーフェン支部の存続決定」（12-12 04:00 の Cron で LLM の記事が採用されていた＝Gemini への接続は本番で動いた）。残り3行は定型（うち2行に「（ほかN件）」）。冒険録9行（すべて「ある冒険者が」）。
- 未確認: その日の LLM の使用トークン数と新聞の本文（`/console/daily` で人間が確認）。

## 2026-12-12: フェーズ4の設計案

- フェーズ3の段はすべて本番反映済み。v0.3.0 の判定を `docs/phase4-design.md` §1 に記録（3つめ「第三者が読める」は人間の判断待ち）。
- ブランチ `phase4-design`（文書のみ）: v0.4.0 の設計案。段 4-1〜4-6、守ること、人間に決めてほしいこと5つ（採用の経路は (C) 下書きをコンソールに出し人間がリポジトリに入れる、を推奨）。
- 次: 人間が §6 を決めたら 4-1（在庫の計測、LLM なし）から。

## 2026-12-12: フェーズ4の合意と 4-1 在庫

- 人間が設計 §6 をすべて推奨どおりに決定（§7）。揺らす NPC は候補だけ示していたため Claude がグレータ（行方不明）を選んだ（変更は 4-4 の前に）。
- タグ `v0.3.0` を `8dbb58d` に打って push。
- ブランチ `phase4-design`（文書）の上にブランチ `inventory`（未取り込み。**Kernel・evolution のため人間のレビュー**）。判断は設計 §8。Kernel `dailyInventory`・`NEWCOMER_TARGETS`、World DO・`DailyGate.inventory`、evolution の runDaily、コンソールの「在庫」の行。
- テスト 183 件成功（`tests/unit/inventory.test.ts`: 新人向け・依頼・前提の事実で閉じたもの・ヴァイデ・その日の開始・冪等、NPC 不在で目標未満の警告。コンソールの表示）。ローカルで2つの Worker と Cron（`inventory 2026-12-11 done`）。
- デプロイすると、7日以内の日すべてに inventory が足りないので、次の Cron でまとめて付く（すべて実行時点の世界で数える）。
- 次: 取り込み・デプロイ（game → evolution）。そのあと 4-2（Consequence）。
- 人間の指示で `inventory`（`phase4-design` を含む）を取り込み・デプロイ。main `8a237dd`。game ステージング `67ce1d69`・本番 `d1a6b25e`、evolution ステージング `eedaa89e`・本番 `28b708ca`。smoke 35/35（両方）。最初の在庫の記録は 12-13 04:00 JST の Cron（7日分まとめて）。

## 2026-12-12: タイトルロゴと favicon

- 人間が用意した画像2枚（横長＝タイトルロゴ、正方形＝favicon・touch icon）。ブランチ `logo`（未取り込み。**wrangler の設定（Workers static assets）を足すので人間のレビュー**）。
- `apps/game/public/`: `logo.webp`（960×480、177KB）、`favicon.ico`（16/32/48）、`icon-32.png`、`icon-192.png`、`apple-touch-icon.png`（180×180。iOS が透明部分を黒で塗るため、ページの暗色 #1b1a17 の上に余白つきで合成）。元画像はリポジトリに入れていない（3MB 前後）。変換は Pillow（スクラッチの venv）。
- `wrangler.jsonc`: `assets.directory = ./public`（本番にも同じ）。ファイルがあるパスだけ assets が返し、それ以外は今までどおり Worker。
- 全ページの head にアイコンの link、CSP に `img-src 'self'`。トップの h1 をロゴ画像（alt「MCP Quest」）に。
- テスト 184 件成功（`public-page.test.ts` にロゴ・アイコン・CSP）。ローカルの wrangler dev で、画像5つが 200（正しい content-type）、`/healthz`・`/api/world` 200、`/mcp` 401、未知のパス 404 を確認。見た目はブラウザで未確認。
- 人間の指示で `logo` を取り込み・デプロイ（game のみ）。main `202d665`。game ステージング `e1e85461`・本番 `053ea4ba`。smoke 35/35（両方）。本番で `/logo.webp`・`/favicon.ico`・`/apple-touch-icon.png`・`/icon-192.png` が 200、トップにロゴの img。見た目は人間の確認待ち。

## 2026-12-12: 冒険録を公開ページから外す

- 人間の決定: トップの冒険録はなくてよい、「（毎朝 4 時に更新）」も消す。ブランチ `hide-adventure-log`（未取り込み）。設計 phase3 §15。
- Kernel `publicSnapshot` から `adventures` と `publicAdventures` を削除（日次ジョブ `adventures` は継続、コンソールのみ）。トップの欄と注記を削除。smoke を 34 項目に戻す。テスト 183 件成功（公開ページ・`/api/world` に冒険録が出ないことを検査）。
- 同ブランチに追加: トップから冒険者数・完了数を消し、遊び方（3段）とルールの欄を追加（設計 phase3 §15）。テスト 184 件成功。見た目はブラウザで未確認。
- 人間の指示で `hide-adventure-log` を取り込み・デプロイ（game のみ）。main `ac37a95`。game ステージング `6d834838`・本番 `8f0bd5af`。smoke 34/34（両方）。本番のトップの見出しは「エルディアの現在」「最近の出来事」「遊び方」「ルール」で、冒険録・件数・「毎朝 4 時」は出ていない。

## 2026-12-12: トップのルールに判定とパラメータ

- 人間の要望: ルールにダイス（1d20）とパラメータの簡単な説明。ブランチ `rules-dice`（未取り込み）。判定式・能力値・技能・HP/MP・攻撃と防御・成長を、Kernel のルールの値に合わせて記載。テスト 184 件成功。
- 人間の指示で `rules-dice` を取り込み・デプロイ（game のみ）。main `65e541a`。game ステージング `7b0289a3`・本番 `01cb51d1`。smoke 34/34（両方）。本番のトップに「判定」「パラメータ」。

## 2026-12-12: 遊び方を先頭に

- 人間の要望: MCP サーバーの URL が埋もれたので遊び方を目立たせたい。ブランチ `howto-first`（未取り込み）。遊び方をロゴの直下に移し、枠（アクセント色の太線）、URL を `.key` の大きな枠、コピーを主ボタンに。テスト追加（順序と URL）。
- 同ブランチに追加: キャッチコピー「MCPサーバーで遊ぶテーブルトークRPG」（大きく、中央）、従来の一文は小さく下に、title も変更。
- 人間の指示で `howto-first` を取り込み・デプロイ（game のみ）。main `e5a2737`。game ステージング `52abe388`・本番 `384f22dc`。smoke 34/34（両方）。本番のトップは「MCPサーバーで遊ぶテーブルトークRPG」→ 遊び方（URL）→ 世界の現在 → 最近の出来事 → ルールの順。

## 2026-12-12: ルールの文を短く

- 人間の指示でトップのルールの箇条を短縮（ブランチ `rules-shorter`、main から。`utterance-kinds` とは独立）。

## 2026-12-12: 発言の見分け方（GM 指針）

- 人間の要望: プレイヤーの発言（話し相手への会話 / 行動 / 自分への問いかけ / GM への状況確認 / メタな質問）を理解して適切に対応させたい。
- 以前の問題: 指針の【基本】が「発言はすべて act、質問も talk/attempt で」だったため、持ち物や状況の確認も act になりうる。act はターンを進め（判定なしでも `max_turns × 2` の上限に数える）、戦闘中は敵が攻撃する（Kernel の act の末尾）。一方で【見せ方】は「状況確認だけならターンを進めない」と矛盾していた。
- ブランチ `utterance-kinds`（未取り込み。**Kernel パッケージ内の指針・ツール説明の変更のため人間のレビュー**）:
  - `GM_INSTRUCTIONS` に【発言の見分け方】（①会話→talk、②行動→affordance/attempt、③自分の確認→get_character/inspect/observe、④状況確認→observe/recap、⑤メタ→get_rules/get_play_budget/list_characters。act は①②だけ・1発言1回まで。混ざった発言、行動が複数、知るために行動が要る問い、独り言、秘密を答えに入れない）。旧「すべて act」の行を削除。
  - `act` のツール説明: 時間が進み戦闘中は敵も動く、確認には使わない。`get_actions` の guidance も同様に。`docs/mcp-contract.md` のプレイの原則を更新。
  - `tests/unit/gm-guidance.test.ts`（5種、ツールの実在、act の説明、長さ 5,000 字未満。現在 3,161 字）。
- 未検証: 実際のチャット AI（Claude など）が新しい指針どおりに見分けるか。デプロイ後にプレイで確かめる。
- 人間の指示で `rules-shorter` と `utterance-kinds`（rebase して上に積んだ）を取り込み・デプロイ（game のみ）。main `b689c62`。game ステージング `48adb6b1`・本番 `752cebdd`。smoke 34/34（両方）。新しい GM 指針は、クライアントが MCP に再接続（新しいチャット）したときから効く。

## 2026-12-13: 4-2 Consequence

- ブランチ `consequence`（未取り込み。**Kernel・世界データ・evolution のため人間のレビュー**）。判断は設計 phase4 §9。
  - 世界データ: `RoleDef` と `roles`（riefen.ts 10、weide.ts 5）、`eldiaWorld.roles`。
  - Kernel `dailyConsequence`（`DAILY_JOBS` の6つめ）、World DO・`DailyGate.consequence`、evolution の runDaily、コンソールの「世界の変化」の行。
- テスト 194 件成功（`tests/unit/consequence.test.ts`: 役割の定義の整合、静かな日、失踪で空いた役割と後継・根拠イベント・翌日は新規でない、役割のない退場と死んだ後継、依存の消失で締まった冒険。コンソールの表示）。ローカルで2つの Worker と Cron（`consequence 2026-12-12 done`）。
- 次: 取り込み・デプロイ（game → evolution）。そのあと 4-3（空いた役割から後継の冒険を開く）。
- 人間の指示で `consequence` を取り込み・デプロイ。main `e0fcc23`。game ステージング `3aee0d43`・本番 `3781921c`、evolution ステージング `b559b5dc`・本番 `a8b9336f`。smoke 34/34（両方）。最初の記録は 12-14 04:00 JST の Cron（7日分まとめて）。

## 2026-12-13: 4-3 後継の冒険

- ブランチ `successor`（未取り込み。**Kernel・世界データ・シナリオのため人間のレビュー**）。判断は設計 phase4 §10。
  - 世界データ: `RoleDef` に `vacatedBy`・`vacancyFact`・`fillFacts`。渡し守に設定。事実 `fact_weide_ferry_vacant`・`fact_weide_ferry_nele`・`fact_weide_rope_ferry`。イネス・ネーレ・ヒルダの噂。
  - Kernel: `roleVacant`、`dailyConsequence` が新しい空きの `vacancyFact` を正史に（`established_facts`）。
  - シナリオ `weide_ferry_successor`@1（generator: スクラッチの `ferry_successor.py`）。`scripts/fact-reachability.ts` が役割の空きを理解。
- テスト 199 件成功（`tests/unit/successor.test.ts`: 到達可能、当日は開かず翌朝開く、再実行で二重にならない、ダイスなしでネーレ・綱渡しの両方の決着、置き換えと役割が埋まる、全員に閉じる。到達可能性テストの期待に連鎖を追加）。
- 本番では、正史で `fact_greta_left_ferry`（「抜かれる杭」の突き出す結末）が立っているときだけ開く。立っていなければ 4-4（増水の夜でグレータが行方不明）まで開かない。
- 次: 取り込み・デプロイ（game → evolution）。そのあと 4-4。
- 追加の修正: 空きの事実は「その日に新しく空いた役割」だけでなく「いま空いていて事実がない役割」にも立てる（4-3 より前にグレータが渡しをやめていた世界でも開くように）。テスト追加。

## 2026-12-13: 4-3 デプロイ

- main `296c818` を ff 取り込み・push。game ステージング `52d32b2c`、本番 `713d8126`、evolution ステージング `986f5fde`、本番 `f2da3ac0`。スモーク両環境 34/34。
## 2026-12-13: 4-4 増水の夜でグレータが行方不明になりうる

- ブランチ `flood-greta`（未取り込み。世界データ・シナリオのため人間のレビュー）。判断は設計 phase4 §11。
  - `weide_flood`@2: 結末 `r_greta_lost`「戻らない舟」（npc_greta missing、`fact_weide_flood_greta_lost`）。増水の夜の正史がない世界だけ。
  - 事実・噂（イネス、ヒルダ）・渡し場の描写差分。
- テスト 202 件成功（`tests/unit/flood-greta.test.ts`: 結末→missing→同日は後継が開かず→翌朝空きの事実→後継が開く。正史がある世界では起きない。ダイスはシードを順に試して中洲が沈むものを使う）。
- 次: 取り込み・デプロイ。そのあと 4-5（LLM のシナリオ下書き）。

## 2026-12-13: 4-4 デプロイ

- main `4520869` を ff 取り込み・push。game ステージング `5e0861e0`、本番 `04d67c45`（evolution は変更なしのため据え置き）。スモーク両環境 34/34。

## 2026-12-13: 4-5 LLM によるシナリオの下書き

- ブランチ `scenario-drafts`（未取り込み。**Kernel・evolution・wrangler の vars のため人間のレビュー**）。判断は設計 phase4 §12。
  - Kernel: `scenarioBrief`（公開の材料だけ）、`checkScenarioDraft`、日次ジョブ `scenario_draft`（`DAILY_JOBS` に追加。結果は `daily_runs`）、コンソールの `scenario_drafts`。
  - game: DailyGate `scenarioBrief` / `scenarioDraft`、World DO、コンソール「シナリオ下書き」。
  - evolution: `src/scenario.ts`（プロンプトと DSL の要約）、ゲートウェイの JSON モード、台帳の枠分け（`:scenario`）、`LLM_SCENARIO_TOKEN_BUDGET` = 30000（ステージング・本番）。
- テスト 208 件成功（`tests/unit/scenario-draft.test.ts`: 材料と下書きに秘密なし、正しい下書きは保存されるが登録・公開されない、既存の正史を立てる・NPC を変える・いま始められない・地域違い・撤退の結末なしは不合格、JSON でない応答は生の文を残す、追いつきの日は呼ばない、JSON モード、新聞の枠を使わない、エディタが落ちても日は止まらない）。
- 未確認: 本物の Gemini が通る JSON を書けるか（初回は取り込み・デプロイの翌朝 04:00。コンソールで確認）。思考トークンが出力上限を食って JSON が途中で切れる可能性がある。その場合は不合格として記録される。
- 次: 取り込み・デプロイ（game → evolution）。翌朝の下書きを見て、プロンプトか上限を調整。そのあと 4-6。

## 2026-12-14: 4-5 デプロイ

- main `8d4b11c` を ff 取り込み・push。game ステージング `98972fc8`、本番 `b2f6ffd6`、evolution ステージング `9197d04d`、本番 `3edab5ec`（`LLM_SCENARIO_TOKEN_BUDGET` 30000）。スモーク両環境 34/34。
- 最初の下書きは 2026-12-15 04:00 JST の日次処理（コンソール「シナリオ下書き」で確認）。

## 2026-12-14: 4-6 群像劇（週1回）

- ブランチ `ensemble`（未取り込み。**Kernel・evolution・wrangler の vars のため人間のレビュー**）。判断は設計 phase4 §13。
  - Kernel: `ensembleSource`、日次ジョブ `ensemble`（`DAILY_JOBS` に追加、日曜以外は `not_due`）、`newsViolations` に長さ上限の引数、コンソールの `ensembles`。
  - game: DailyGate `ensembleSource` / `ensemble`、World DO、コンソール「群像劇」。
  - evolution: `src/ensemble.ts`、台帳の枠 `:ensemble`、`LLM_ENSEMBLE_TOKEN_BUDGET` = 10000。
- テスト 211 件成功（`tests/unit/ensemble.test.ts`: 日曜だけ1回書く、材料に正史と冒険録が入りプレイヤー名・秘密は入らない、別枠の予算、コンソールのみで公開ページに出ない、材料外の名前・プレイヤー名・記号・長すぎは不合格、平日は not_due、静かな週はなし）。
- 未確認: 本物の Gemini の出来。初回は 2026-12-21 04:00（12-20 日曜分）。
- これで phase 4 の 4-1〜4-6 がそろう。次: 取り込み・デプロイのあと、4-5 の初回の下書き（12-15 朝）と群像劇（12-21 朝）を見て調整。phase 4 の判定（spec §18 v0.4.0）の確認。
## 2026-12-14: トップページのリンクプレビュー

- ブランチ `og-image`。トップページに Open Graph と X カード（`summary_large_image`）のタグ。画像はタイトルロゴから作った `apps/game/public/og-image.jpg`（1200×630、白で上下を埋めた）。URL はリクエストのオリジンから絶対 URL で出す（ステージング・本番で自動的に切り替わる）。

## 2026-12-14: 4-6・リンクプレビューのデプロイ

- main `233a7f5`（群像劇 + OG/X カード）を ff 取り込み・push。game ステージング `108b9e18`、本番 `cb4ce219`、evolution ステージング `025cac8f`、本番 `64988398`（`LLM_ENSEMBLE_TOKEN_BUDGET` 10000）。スモーク両環境 34/34。本番のトップに og:image・twitter:card が出て、`/og-image.jpg` が 200（image/jpeg）。
- 次に見るもの: 12-15 朝のシナリオ下書き、12-21 朝の群像劇（どちらもコンソール）。

## 2026-12-14: フェーズ4の判定とフェーズ5の設計案

- ブランチ `phase5-design`（文書のみ）。phase4 §14 に v0.4.0 の判定（テストで満たす、本番では未発生・運用で確認）。`docs/phase5-design.md` に v0.5.0 の設計案（Lore と百科事典 → 未解明の謎を冒険で確定 → 知識の伝播 → 未定義への要求 → LLM の Lore 下書き）。
- **人間の判断待ち**: phase5 §6（百科事典の公開、最初の謎、伝播の範囲、v0.4.0 のタグ）。合意までは 5-x の実装に入らない。

## 2026-12-15: フェーズ5の合意と 5-1 百科事典

- 人間「merge, deploy して進めてください」で phase5 §6 を推奨どおり合意。`phase5-design` を main に ff 取り込み（文書とテストのみのためデプロイなし）。負荷の高いマシンでシミュレーションのテストが 5 秒で切れたので 30 秒に（`fa362f3`）。
- ブランチ `phase5-lore`: `LoreDef`・`loreDefinitionErrors`（world/Kernel）、Kernel `publicLore()`、DO・`WorldStub`、公開ページ `/lore` とトップのリンク、smoke に百科事典（37 項目）。**Kernel と公開ページの変更のため人間のレビュー対象**。
- テスト 219 件（`tests/unit/lore.test.ts`: 定義の検査、未解明は答えを出さない、答えは日次報告の翌朝から、同じ日に二人が解いても正史は先の一つ、秘密を出さない、ページのエスケープとリンク）。
- v0.4.0 のタグはまだ（12-15 朝のシナリオ下書きをコンソールで見てから）。次: 5-2（遺跡の由来・古井戸の光を未解明の項目にし、冒険の結末で答えを確定）。

## 2026-12-15: 5-1 百科事典のデプロイ

- main `3ad0b44` を ff 取り込み・push。game ステージング `e0a0f8b0`、本番 `91376d5a`（evolution は変更なし）。スモーク両環境 37/37。
- 本番 `/lore`: 8項目。ゴブリン・古井戸・鐘・橋の4つはすでに正史の答えが出ている。遺跡の扉と渡しの継ぎ手は「未解明」。
- 次: 5-2（遺跡の由来・古井戸の光の正体を新しい未解明の項目にし、冒険の結末で答えを確定。シナリオは版上げ）。

## 2026-12-15: 判定の予告（数字を見せる）

- 人間の判断「数字まで見せる形にしてみよう」。ブランチ `check-preview`（**Kernel・MCP の指示の変更のため人間のレビュー対象**）。
- `get_actions` の `affordances` に `checks`（難易度・修正値・必要な目・成功率）と `failure_cost`。会話の山場（判定のある talk の仕掛け）も載せる。調査は載せない。汎用 `attempt` の難易度は数字つき。
- `GM_INSTRUCTIONS` に【判定の予告】: 失敗に代償がある判定は、送る前に数字を伝えて挑むか確かめる。代償なし・調査・戦闘の攻防は確認しない。ルール説明（`get_rules` の checks）と公開ページのルールにも一文。
- これまで「DC を GM に出さない」としていたテストを、予告の数字と実際の判定が一致するテストに置き換えた。
- 未検証: 実際の Claude が、予告と確認を過不足なく行うか（毎回聞きすぎないか、黙って振らないか）。次のプレイで確認する。phase 5 の 5-2 はこのあと。

## 2026-12-15: 判定の予告のデプロイ

- main `586a68b` を ff 取り込み・push。game ステージング `ff91d25b`、本番 `52619ab1`。スモーク両環境 37/37。本番トップのルールに予告の一文。
- MCP クライアントは接続時に `GM_INSTRUCTIONS` を受け取るので、既存の接続はコネクタの再接続（または新しい会話）で新しい指示になる。

## 2026-12-17: ステージングの監視 CRITICAL（HEAD /api/world → 404）

- monitor.wagaya.org で staging の到達性が「HTTP 404」。GET `/api/world` は 200 だったが、HEAD は `/`・`/lore`・`/api/world` が 404（ルートが GET のみ一致し、末尾の not found に落ちる。最初の実装からこの挙動）。監視は HEAD で確認していると判断（監視側の設定は 401 で見られず、未確認）。
- ブランチ `claude/zen-gates-ag0ajv`: `apps/game/src/app.ts` で公開の読み取りルート（`/`・`/lore`・`/api/world`・`/healthz`）の HEAD を GET と同じステータス・ヘッダー、本文なしで返す。テスト 8 件追加（計 227、`npm run ci` 成功）。
- game ステージングにデプロイ（version `6e3f3131`）。HEAD/GET とも 200、POST `/api/world` は 404 のまま。スモーク 37/37。
- 人間の指示で main に ff 取り込み（`471ec9a`）、本番デプロイ（version `55830968`。初回は Cloudflare API のレート制限 code 971 で失敗し、約2分待って再実行）。本番の HEAD/GET とも 200（デプロイ直後の数秒は `/`・`/lore` の HEAD が 404 で、反映待ちだった）。スモーク本番 37/37。

## 2026-12-15: 5-2 未解明の謎を冒険で確定

- ブランチ `phase5-mysteries`。百科事典に「古井戸の光の正体」「丘の上の遺跡の由来」（未解明）。`glowing_well`・`ruins_door` を v2 にし、結末＋手がかりで答えの事実を立てる（設計 phase5 §8）。
- テスト（`tests/unit/mysteries.test.ts`）: 答えの到達可能性、ダイスなしの経路で答えが立ち翌朝に百科事典へ、同時発見は先が正史・あとは個人の歴史、手がかりなしでは未解明のまま、遺跡の墓所の答え。
- これで v0.5.0 の判定1・2 をテストで満たす（本番での発生は未確認）。次: 5-3 知識の伝播。

## 2026-12-18: 5-2 のデプロイ

- origin/main に 12-17 の HEAD 対応（`236cf84` ほか）が先に入っていたため、`phase5-mysteries` をその上に rebase（handoff の衝突は両方残した）。CI 232 件成功。main `b79f73b` を ff 取り込み・push。
- 最初の push が拒否されたあとの本番デプロイのコマンドは実行されていない（本番の最新デプロイが 12-17 の `55830968` のままだったことを確認）。
- game ステージング `7c94435d`、本番 `a8c3c79e`。スモーク両環境 37/37。本番 `/lore` に「古井戸の光の正体」「丘の上の遺跡の由来」（未解明）。本番では古井戸の行く末はすでに正史だが、`glowing_well` は未プレイのキャラクターなら遊べ、光の正体は別グループなのでまだ確定できる。
- 次: 5-3 知識の伝播。

## 2026-12-18: 5-3 知識の伝播

- ブランチ `phase5-propagation`（**Kernel・MCP の指示の変更のため人間のレビュー対象**）。設計 phase5 §9。
- 事実の `spread`、場所の `rumorHub`、Kernel の `rumorFor`（拠点の NPC との会話で1つずつ、翌朝から）、応答の `rumor_heard`、GM 指示に一文。`glowing_well` v3（子守唄を知る者の解き方）。
- テスト（`tests/unit/propagation.test.ts`）: 定義の検査、翌朝から酒場の主人が1回だけ伝えて覚える、地域をまたぐ印、拠点以外・印なしは広まらない、覚えた噂で新しい解き方が開く、噂なしでは出ない。
- 未検証: 実際の GM が `rumor_heard` を自然に語るか。本番では答えの事実がまだ立っていないので、噂が出るのは誰かが謎を解いた翌朝から。

## 2026-12-18: 5-3 のデプロイ

- main `e6fee72` を ff 取り込み・push。game ステージング `12ce5b26`、本番 `5490dfd0`。スモーク両環境 37/37。

## 2026-12-18: 5-4 調査の要求

- ブランチ `phase5-inquiries`（**Kernel・MCP の指示の変更のため人間のレビュー対象**）。設計 phase5 §10。`act` の `inquire`、ライセンス `unknown`、`inquirySummary` とコンソール「調査の要求」。DB の変更なし。
- テスト（`tests/unit/inquiries.test.ts`、コンソールのエスケープ）: 答えず記録だけ・状態を変えない、GM の行動一覧と運営の集計、1日3件と機能提案の枠は別、subject 必須、GM 指示。
- 未検証: 実際の GM が、地図にないものを調べようとしたときに inquire を選び、答えを作らずに描くか。次: 5-5（要求の多い対象から LLM が Lore と短い冒険を下書き、採用は人間）。

## 2026-12-18: 5-4 のデプロイ

- main `a9849e5` を ff 取り込み・push。game ステージング `0aa3a1fa`、本番 `98df0c67`。スモーク両環境 37/37。evolution は変更なし。

## 2026-12-18: 5-5 百科事典の項目の下書き

- ブランチ `phase5-lore-drafts`（**Kernel と evolution のプロンプトの変更のため人間のレビュー対象**）。設計 phase5 §11。
- 4-5 のシナリオ下書きの経路を使う。直近14日に2人以上が尋ねた対象があれば、その朝の下書きは `lore`（未解明の項目）つきでその対象に応える。Kernel が項目・答え・到達性を検査し、コンソールに出す。採用は人間。日次ジョブ・DB・予算の枠は増やしていない。
- テスト（`tests/unit/lore-drafts.test.ts`、下書きの雛形は `tests/helpers/draft.ts` に移動）: 1人では来ない、2人で題材になる、プレイヤーの文の平らげ、検査通過と公開されないこと、翌日は繰り返さない、不合格の4例。
- 未検証: 実際の Gemini の出力。本番で同じ対象を2人が尋ねるまでこの回は起きない。
- これでフェーズ5の段はすべて実装。次: v0.5.0 の判定（設計 §0 の1・2 はテストで満たしている。本番での発生は未確認）と、残っている v0.4.0 タグの判断（12-15 のシナリオ下書きの確認）。

## 2026-12-19: 5-5 のデプロイとフェーズ5の判定

- main `532e68f` を ff 取り込み・push。game ステージング `946bca89`、本番 `7c690da8`。evolution（プロンプト変更）ステージング `084346d7`、本番 `bf1051a7`。スモーク両環境 37/37。
- フェーズ5の判定を設計 §12 に記録: 2つの判定はテストで満たす、本番では未発生（遺跡の由来・古井戸の光はまだ未解明）。タグ `v0.4.0`・`v0.5.0` は人間の判断待ち。
- 次の候補: 人間による実際のプレイでの確認（判定の予告・噂・inquire の GM の振る舞い）、12-15 のシナリオ下書きの確認と v0.4.0 タグ、12-21 の群像劇の確認、フェーズ6（v0.6.0 自己進化）の設計案。

## 2026-12-19: フェーズ6の設計案

- ブランチ `phase6-design`。`docs/phase6-design.md`（案）。段は 6-1 `act` の行動 `propose`、6-2 要求の状態と重複整理（マイグレーション・コンソールの POST）、6-3 本人への知らせ、6-4 発明史 `/inventions`、6-5 手動実装の1件（判定）、6-6 日次の要求整理の下書き（LLM）。
- §6 の4点（入口・発案者の公開・最初の1件・状態を動かす手段）は人間の決定待ち。決まるまで実装しない。

## 2026-12-19: フェーズ6 合意と 6-1 機能提案の入口

- 設計 `docs/phase6-design.md` を main に取り込み（docs のみ、デプロイなし）。§6 は人間「merge, deploy して進めてください」で推奨どおり合意。
- ブランチ `phase6-propose`（**Kernel・MCP の指示の変更のため人間のレビュー対象**）。`act` の `propose`、ライセンス `research`、GM 指示に一文、契約表に1行。機能要求の1日1件の枠から `replan` と調査の要求を外した。DB の変更なし。
- テスト（`tests/unit/proposals.test.ts`）: 記録だけで何も与えない・ターン予算を使わない、1日1件を対応していない行動と共有、kind と長さ、GM 指示。
- 未検証: 実際の GM の振る舞い。次: 6-2（要求の状態と重複整理、マイグレーションとコンソールの POST。人間のレビュー対象）。

## 2026-12-19: 6-1 のデプロイ

- main `f3cb0fb` を ff 取り込み・push。game ステージング `4be7a500`、本番 `60f597b9`。スモーク両環境 37/37。evolution は変更なし。

## 2026-12-19: 6-2 機能要望の状態と重複の整理

- ブランチ `phase6-request-states`（**Kernel・DB（マイグレーション 4）・運営コンソールの書き込み操作のため人間のレビュー対象**）。設計 phase6 §9。
- 状態（spec §10.3）と遷移、重複のまとめ、履歴、コンソールの一覧・詳細・操作（Access・同一オリジン・理由必須・監査ログ）。本番に出すとマイグレーション 4 が World DO の初期化で適用される（既存の機能要望の queued → submitted）。
- テスト（`tests/unit/feature-requests.test.ts`）: マイグレーションの対象の絞り込み、遷移・理由・履歴・監査、重複のまとめ（重複の重複・まとめ先が重複・重複は動かない）、調査の要求は対象外、フォームの検査、エスケープ。
- 未検証: 本番の Access 越しの操作。次: 6-3（提案した本人への知らせ）。

## 2026-12-20: 6-2 のデプロイ

- main `9376ba2` を ff 取り込み・push。game ステージング `7721f0eb`、本番 `a8cda5c5`。スモーク両環境 37/37。evolution は変更なし。マイグレーション 4 は本番 World DO の次の初期化で適用される。
- 未検証: 本番コンソールで Access 越しに要望の状態を変える操作（人間のブラウザ操作が必要）。

## 2026-12-20: 6-3 提案した本人への知らせ

- ブランチ `phase6-notify-proposer`（**Kernel・DB（マイグレーション 5: `feature_requests.told_at`）のため人間のレビュー対象**）。設計 phase6 §10。
- `get_my_account.my_proposals`（本人の propose、状態の説明、運営のひとこと。運営者・理由・他人の言葉は返さない）、`resume_game.proposal_news`（公開になった提案を一度だけ）、GM 指示。コンソールの「本人へのひとこと」欄に、まとめた重複の提案者にも見えると明記。
- テスト（`tests/unit/proposal-status.test.ts`）: 本人の提案だけ、運営の理由が漏れない、まとめた要望はまとめ先に従い他人の言葉を出さない、公開の知らせは各提案者に一度ずつ、見送りは知らせない。
- 未検証: 実際の GM の伝え方。次: 6-4（発明史 `/inventions`）。

## 2026-12-20: 6-3 のデプロイ

- main `6ef5b60` を ff 取り込み・push。game ステージング `77a0ccee`、本番 `642a199d`。スモーク両環境 37/37。evolution は変更なし。マイグレーション 4・5 は本番 World DO の次の初期化で適用される。

## 2026-12-20: 6-4 発明史

- ブランチ `phase6-inventions`（Kernel・運営コンソールの書き込み操作のため人間のレビュー対象。マイグレーションなし）。設計 phase6 §11。
- 公開にするには運営が書く見出しと説明が必須。公開の世界の出来事 `invention.released` を記録し、`/inventions` に載せる（発案者は匿名、人数だけ）。トップからリンク、スモーク 40 項目。新聞への掲載は見送り（日報と新聞の検査が事実ベースのため）。
- テスト（`tests/unit/inventions.test.ts`）: 見出し・説明の必須と検査、公開の出来事と監査、公開一覧にプレイヤーの言葉・ID・アカウントが出ない、コンソールのフォーム、ページのエスケープ。
- 未検証: 本番で公開まで進めた要望はまだない。次: 6-5（手動実装の1件。人間が本番の要望から選ぶ。12-31 までに無ければテストプレイ由来の改善）。

## 2026-12-20: 6-4 のデプロイ

- main `b0e0889` を ff 取り込み・push。game ステージング `a746cb66`、本番 `f20bfdbd`。スモーク両環境 40/40（`/inventions` を含む）。evolution は変更なし。

## 2026-12-20: 6-6 要望整理の下書き（6-5 の選定待ちの間に先行）

- ブランチ `phase6-triage-draft`（Kernel・evolution（LLM・予算）・日次ジョブの追加のため人間のレビュー対象。マイグレーションなし）。設計 phase6 §12。
- 日次ジョブ `triage`: 受付の機能要望がある朝、LLM が重複の候補・作り方の見立て・ひとこと・関係する名前を下書き。Kernel が検査して残し、コンソールに出す。要望の状態は変えない。予算は別枠 `LLM_TRIAGE_TOKEN_BUDGET` 20,000（staging・本番とも wrangler.jsonc）。
- `DAILY_JOBS` に追加したので、デプロイ後の最初の日次実行で直近7日が「triage だけ未完了」になり、それぞれ記録される（LLM は最新の日だけ）。
- テスト（`tests/unit/triage.test.ts`）: 元資料（平らにした文、アカウントなし）、検査（未知の ID・重複・既知でないまとめ先を捨てる、名前の絞り込み）、状態・監査に触れない、冪等、none/rejected/quiet、最新の日だけ・別枠の予算、コンソールのエスケープ。
- 未検証: 実際の Gemini の下書き。次: 6-5（人間が本番の要望から1件を選ぶ）。

## 2026-12-20: 6-6 のデプロイ

- main `aabde6e` を ff 取り込み・push。game ステージング `02a32687`・本番 `4d6d4bf0`、evolution ステージング `9f4be235`・本番 `641dbfd1`（`LLM_TRIAGE_TOKEN_BUDGET` 20000）。スモーク両環境 40/40。
- 最初の確認は 12-21 04:00 JST の日次実行後（コンソール「要望整理の下書き」と evolution のログ `daily: triage`）。受付の要望がなければ quiet で LLM は呼ばない。
- 次: 6-5（人間が本番の要望から1件を選ぶ。12-31 までに無ければテストプレイ由来の改善を「プレイ発」として扱う）。

## 2026-12-21: ステージングの監視を終了（12-17 の原因の訂正）

- 人間の指示で、ステージング（`mcp-quest-game`）を monitor.wagaya.org の監視対象から外した（チェック履歴も削除）。このリポジトリに監視用のコードや設定はなく、コードの変更はない。
- 12-17 の「監視は HEAD で確認している」という判断は誤り。monitor のコードは GET のみを使い、HEAD 対応のデプロイ後も監視の 404 は続いていた。同じ時間帯に `*.workers.dev` の URL で監視していた別の3サービスも同じ 404 で、原因は monitor の Worker（cron）から同じアカウントの `*.workers.dev` への fetch にあると推定（未確定。monitor 側で対応中）。
- HEAD 対応（`471ec9a` まで）は害がないので残す。

## 2026-12-22: 6-5 のプレイテスト由来候補を前倒しで確認

- 本番の要望は0件との報告を受け、人間の了承で前倒し。作業ブランチ `stop-staging-monitoring`（新規ブランチの作成は環境の `.git` 書き込み制限で失敗）。
- 「ゴブリンたちの村」の鉱山入口で見張りを隠密でかわす場面を再現。予告を読み直しても場面・キャラクター・冒険権は変わらず、行動を確定すると予告と同じ条件で1回だけ判定することを回帰テストで確認。全274テスト、型検査、LLM-Free 検査、全21シナリオのコンパイルが成功。シナリオ検査は tsx CLI の IPC が環境で拒否されたため `node --import tsx scripts/check-scenarios.ts` で実行。
- 次の確認は実際の MCP クライアントで、見張りを隠密でかわすと宣言し、成功率と失敗の代償が語られるまで `act` が送られないか、見送ったときにターンが進まないかを見る。6-5 の改善項目の選定・公開は未完了。

## 2026-12-25: 7-1 の取り込みと 7-2 の候補レポート

- 7-1 を main `068436a` に fast-forward で取り込み、push。game ステージング（世界 `dev`）に version `a96b3078` をデプロイし、スモーク 40/40。
- 7-2 は作業ブランチ `phase7-candidate-report`。ローカル検証コマンドで検証済みの候補と引き継ぎをJSONに保存できる。既存ファイルを保持し、検証失敗時はレポートを作成しない。
- 次は隔離実行と運営側の予算管理への接続。実行基盤と予算上限の具体値は設計 §「初回試験で決めること」を参照。

## 2026-12-25: 候補レポートの取り込みと開発用トークン枠

- 候補レポート保存を main `62c2828` に fast-forward で取り込み、push。game ステージング（世界 `dev`）に version `cd1dcc08` をデプロイし、スモーク 40/40。
- 作業ブランチ `phase7-development-budget`。運営側の台帳で開発の実行IDを専用の枠で扱う。初期値は0。呼び出し前の予約、実測値での精算、再試行時の重複防止、他の枠との分離をテストする。
- 隔離環境からの呼び出し、予算値の設定、費用と実行時間の上限は未接続。

## 2026-12-25: 開発用トークン枠の取り込みと呼び出し回数の上限

- main `b6bc527` を fast-forward で取り込み、push。evolution ステージング version `788b540f`。ゲーム側スモーク40/40。evolutionの公開HTTPは404。定期実行と開発用外部呼び出しは未確認。
- 作業ブランチ `phase7-development-call-limit`。開発専用枠に世界日ごとの呼び出し回数上限を追加し、未設定時は0件。処理中・失敗も枠に数え、同じステップの再試行では追加消費しない。
- 次は隔離実行との接続、実行時間と費用の上限、設定値を決めて検証する。

## 2026-12-26: 7-2 シナリオ改訂のローカル開発ジョブ

- 作業ブランチ `phase7-local-development`（onishi/dev-hub#6）。偽応答を開発用ゲートウェイと台帳に通し、独立した Git リポジトリにシナリオ1ファイルの候補を作る。7-1 の検証後に候補参照とレポートを保存する。
- 4つの上限、停止時の記録、保存済み応答による再開、ベースの対象が変わった場合の停止を追加した。実行例はフェーズ7設計を参照。
- 未検証は実際の隔離基盤と LLM での予算・時間計測、旧版エピソードの実クライアントでの継続。次は人間が隔離基盤と予算値を決め、7-3 の日次起動と翌日の再開に進む。

## 2026-12-26: 7-2 Sandbox のローカル接続

- 作業ブランチ `phase7-sandbox-development`（onishi/dev-hub#7）。SDK 1.0.1 の内部 RPC と既存の EvolutionLedger を接続した。1世界日の160,000トークン・2回・1ドル・10分の枠で、偽応答から候補と再開資料を作る。
- ローカル Wrangler と OrbStack で検証した。SDK の起動設定だけではローカル Docker に外向き経路が残ったため、ローカルではネットワーク名前空間を分離し、HTTPS と公開 IP への TCP が失敗することを確認した。改訂の修正1回、費用精算、候補保存と停止後の再読込を確認した。成功・ベース不一致・1秒の時間切れの各試験で、コンテナが停止した。
- 未検証はデプロイ先の egress 遮断・起動と停止・課金、実モデルのトークン見積もりと利用明細。次は有料 Workers プランと利用枠を人間が確認し、承認後にステージングで実基盤を検証する。7-3 の日次起動と翌日再開は後続。

## 2026-12-26: 7-2 ステージング実基盤の試験

- 作業ブランチ `phase7-sandbox-staging`（onishi/dev-hub#9）。Evolution ステージングの一時 Cron で Sandbox を実行した（試験版 `8d9039f8`、復帰版 `c451fdf7`）。本番は dry-run でバンドル・バインディングの一致と、実デプロイ一覧の不変を確認した。
- HTTPS／公開 IP への通信遮断、偽応答2回（700トークン、0.00339ドル換算）、候補とレポートの停止後再読込、3ケースの停止を確認。Cloudflare のインスタンス一覧は全件 `inactive`。計測は成功52.382秒、ベース不一致31.928秒、時間切れ1.941秒。既存 EvolutionLedger の名前空間と直近6世界日の集計は一致。
- 試験 Cron と予備の試験キューは削除し、開発上限は未設定に戻した。通常 Cron と公開404を確認。ゲームの登録なしスモークは28/28。次は2026-12-27 04:00 JST の定期実行と Containers 実使用量・実請求額の確認。実 LLM の接続は別途承認待ち。

## onishi/dev-hub#12 の1件試験

- `issue12-staging-llm` で Worker のゲートウェイを試験専用に接続し、ヨハンの会話追加を DSL と差分の両方で検証する。固定 ID の開始記録で再実行を防ぐ。
- 手動ワークフローの準備、日次確認、Cloudflare 権限、復帰手順は `docs/operations.md` を参照。ステージングのデプロイ、実 LLM、Actions 上の試験と復帰は未確認。

## 2026-12-30: #12 の実 LLM 試験完了（ステージング）

**2026-12-31 の追跡確認（7-2）:** 本人が Cloudflare Observability で、通常のステージング Worker の 04:01:43 JST の scheduled イベント（`0 19 * * *`）が `daily: 1 done, 0 failed` で終わったことを確認した。Containers の画面では稼働数0、CPU・メモリ・ディスクの現在使用量0。試験後に通常Workerへ復帰した既存の記録とも一致する。課金画面の現在の期間にはコンテナの課金使用量は表示されていなかった。Google AI Studio でも利用量・費用の画面を確認したが、全キー・全モデルの集計であるため、この開発ジョブ1件だけの実請求額は分離できない。反映遅延の可能性もあり、台帳の換算値や公式単価による概算を実請求額として扱わない。固定IDは再実行せず、試験枠の再有効化、追加モデル呼び出し、本番変更なし。

- 04:01:39 JST の日次処理は `daily: 1 done, 0 failed`（世界日 2026-12-29）。GitHub の `staging` 環境から main のみを許可し、認証情報は Secrets に設定した。
- [確認だけ](https://github.com/onishi/mcp-quest/actions/runs/52711430673) が成功した後、[1件実行](https://github.com/onishi/mcp-quest/actions/runs/52711813802) を1回だけ実施。試験と通常 Worker への復帰、成果物の保存がすべて成功した。対象は `mcp-quest-evolution` のみ（本番のデプロイなし）。ベース `2e44425703f73635e9f3cc8ee23a7916aeaceaef`。
- 成果物 `staging-escort-trial`（2027-03-30 まで、SHA-256 `af68b61835c82814cdb18146e2d85817ae93af7ca1157560db7a9ffc50072aa3`）の `result.json` は `reason: complete`、`running: false`、5検証（escort_scope、scope、version、compile、reachability）を通過。全体119.550秒、2呼び出し、28,990トークン。
- 計測値（費用は台帳の保守的な換算。実請求額ではない）:

| 呼び出し | 予約 入力 / 出力 | 実測 入力 / 出力 / 思考 | 実測秒 | 予約 USD | 台帳消費 USD |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 19,556 / 32,000 | 5,364 / 5,124 / 935 | 30.826 | 0.269334 | 0.0534885 |
| 2 | 38,960 / 32,000 | 10,743 / 5,121 / 1,703 | 37.501 | 0.298440 | 0.0672945 |
| 合計 | 58,516 / 64,000 | 16,107 / 10,245 / 2,638 | 119.550（ジョブ全体） | 0.567774 | 0.120783 |

- 最大予約0.624ドル、1ドルの上限内。[公式単価](https://aistudio.google.com/docs/pricing#gemini-3.8-flash) の 2026-12-30 の通常料金（100万入力0.75ドル、出力・思考3.75ドル）なら同量の概算0.0603915ドル。台帳の1.50/7.50は2027-01-01以降の単価に相当する。
- 候補は `escort_herbs.json` の version 1→2 と、狼の障害を越えてから森際でヨハンに話しかけると一度だけ現れる会話 `t_client_after_wolves` の追加。既存の判定・時計・報酬・決着・ほかの場面は変更なし。差分は成果物の `candidate.diff` に保存されている。onishi は候補採用を別 PR で進めると決定。試験自体は完了、候補のマージとデプロイは別判断。
- 固定IDの実行記録と台帳は保持。再実行しない。次の日次起動の実測と実請求明細は未確認。

## 2026-12-31: 7-3 日次起動と翌日の再開（偽応答）

- 作業ブランチ `claude/daily-development-resume`（onishi/dev-hub#90）。`development-entry.ts` の Cron で、世界の日次処理のあとに開発ジョブを1回進める。`worldId:worldDay:development` ごとに1行を `EvolutionLedger` に記録し、同じ日の再試行では何もしない。翌日は未完了のタスクを先に、保存済みの応答から再開する。
- 対象シナリオの内容がベースの更新で変わっていれば止める。同じなら、新しいベースで保存済みの応答を検証し直す。人の確認が要る停止は、承認の内容が変わるまで再開しない。
- 既定は無効。`DEVELOPMENT_DAILY` は未設定で、通常の入口は応答を渡さない。実モデル、本番、Secrets、`wrangler.jsonc` は変えていない。本番の入口は開発ジョブを読み込まない。`EvolutionLedger` には空の表 `development_runs` が次のデプロイで加わる。
- 自動テストは実物の Ledger と Sandbox のクラスを偽コンテナで動かし、予算切れ、時間切れ、異常停止、報告の消失、ベース不一致、複数日の再開、進まない繰り返しの停止を確認する。未確認は、実際の Cron・Sandbox・Durable Object での複数日の実行。
- 次は、人間の承認を得てステージングで偽応答の日次実行を2日続けて確認する。試験用の入口、設定、手動の Actions は用意した（[手順](../docs/operations.md#日次の開発ジョブをステージングで2日続けて試す7-32027-01-02-に完了)）。試験は未実施。

## 2027-01-01: 6-5 峠の薬草商の道中（codex/94-escort-road）

- escort_herbs v3 の road だけ、遠吠え・山鳩・綿毛の3通り。保存済みの種とノード ID で説明を選ぶ。判定・冒険権・報酬・事実は従来どおり。旧版は保存済みの内容で継続。
- 未公開。Kernel の人間レビューが必要。復帰試験中のステージング反映は保留。承認後の本番で onishi が2回以上受注して確認する。
- 公開前に本番の要望を照合。該当があれば公開後に released と発明史・本人通知を確認。なければテストプレイ由来の例外を ROADMAP に記録し、発明史には載せない。

### 公開の記録（2027-01-02）

- onishi の承認で PR #15 を main に取り込み（`986e98b`）、game をステージング、本番の順にデプロイした。スモークは両環境とも 40/40。evolution、Secrets、設定は変えていない。

| 環境 | 反映前（戻し先） | 反映後 |
|---|---|---|
| ステージング | `3fc67605-6f78-434a-b60f-0e695ecf22df` | `747a9df7-f38c-4ba8-8abb-48db914a5103` |
| 本番 | `2f2d5ec9-f532-482c-a0dd-aa13b9b07257` | `7f845e24-9429-4c04-8a40-68e36fc630b9` |

- 本番の要望の照合は済み（2027-01-01、onishi が一覧を見て該当なし）。上の「公開前に照合」はこれで完了。テストプレイ由来の例外として扱い、発明史には載せず、要望の状態も動かさない。
- 未確認: ログイン後の実クライアントでのプレイ。次は onishi が本番で同じ依頼を2回以上受け、道中の描写の違いを確かめる。独立した抽選なので、約3回に1回は前回と同じ描写になる。
- 追記（2027-01-02）: onishi が本番で再受注を試し、「全部できたと思う。描写の違いはあまり大きくは感じなかったかも」と答えた。仕組みは働いているが、道中の最初の一文だけの違いでは効果が小さい。ほかの護衛依頼へ広げるか、出来事まで変えるかは未決定。使ったクライアント（Claude か ChatGPT か）は聞いていない。

## 2027-01-02: 7-3 ステージングの2日間試験の完了と、制限時間のタイマーの修正

- 試験 `issue90-daily-1`（開始 run 52996283037、復帰 run 53231837523）。1日目は `call_limit` で止まり、2日目は保存済みの応答から再開して `complete`（検証4つ、候補 `c161ef91`）。両日とも 04:30 の再試行で追加の消費はなく、通常の日次処理は `0 failed`。
- 復帰後、Cron は `0 19 * * *` だけ、動いているコンテナは0（onishi が Cloudflare の画面で確認）。公開 HTTP は404（2027-01-02 に確認）。
- 1日目の 04:11 に `Network connection lost.` が3件出た。ジョブの終了後も10分の制限時間のタイマーが残り、もうないコンテナに中断を送ったためと見ている。`development-sandbox.ts` で、終了時にタイマーを取り消すようにした。
- この修正は自動テストだけで確認した。実際の Sandbox では試していない。既定は無効で、次に Evolution をデプロイするときに入る。今回はデプロイしていない。
