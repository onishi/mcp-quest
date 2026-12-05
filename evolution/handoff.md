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
