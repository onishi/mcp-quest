# 運用メモ（MVP）

## ステージング

- URL: https://mcp-quest-game.wagaya.workers.dev （MCP: `/mcp`、世界 `WORLD_INSTANCE=dev`、Worker `mcp-quest-game`）
- ログイン: Wagaya ID（`WAGAYA_CLIENT_ID` は `wrangler.jsonc`、`WAGAYA_CLIENT_SECRET` は Secret）。2026-12-05 設定。実ログイン → ツール実行は未確認。
- Secret: `ADMIN_TOKEN`、`WAGAYA_CLIENT_SECRET`。
- 運営コンソール: Access 未設定のため `/console` は 404（意図どおり閉じている）。

## 本番

- URL: https://mcp-quest.wagaya.org （MCP: `/mcp`、世界 `WORLD_INSTANCE=eldia-production`、Worker `mcp-quest-game-production`、カスタムドメイン）
- ログイン: Wagaya ID（招待なし）。Secret: `WAGAYA_CLIENT_SECRET`、`UNLIMITED_ADVENTURE_ACCOUNT_IDS`。`ADMIN_TOKEN` は未設定（`/admin/*` は常に 401）。
- 運営コンソール: `/console`（Cloudflare Access、チーム `cinema-timetable.cloudflareaccess.com`）。2026-12-04 から稼働。
- デプロイは人間の明示的な指示がある場合のみ（AGENTS.md）。デプロイ後は smoke を実行する（下記）。

## デプロイ手順

新しい環境を作るとき:

1. KV ネームスペースを作成し、`apps/game/wrangler.jsonc` の `OAUTH_KV` の id を置き換える。
   `npx wrangler kv namespace create OAUTH_KV`
2. Wagaya ID にアプリを登録し、クライアント ID を `WAGAYA_CLIENT_ID`（vars）に、シークレットを Worker の Secret `WAGAYA_CLIENT_SECRET` に設定する。登録とシークレット設定は wagaya-auth の provisioning CLI（`scripts/provision-app.mjs`）で一度に行える。シークレットはチャット・ログ・git に出さない。LLM 用の Secret は**設定しない**。
3. `PUBLIC_ORIGIN` を vars に設定する（OAuth の resource 識別子とコールバック URL に使う）。
4. 運営コンソールを使う場合は Cloudflare Access を設定する（下記「運営コンソール」）。
5. `npx wrangler deploy`（本番は `--env production`。世界は `WORLD_INSTANCE` で分離される）。
6. Claude の「カスタムコネクタ」に `https://<host>/mcp` を登録し、ログイン → ツール実行、別チャットからの再開を確認する。

本番へのデプロイは人間の明示的な指示がある場合のみ（AGENTS.md）。

### GitHub Actions から本番に反映する

Mac がなくても、Actions の「本番に反映（手動）」から `main` を反映できる。人間の指示がそのつど要ることは変わらない。処理は `scripts/deploy-production.ts`。

- **確認だけ**（既定）: `npm run ci` のあと、公開中の版を表示し、本番に smoke を実行する。デプロイしない（smoke は OAuth クライアントを1件登録する）
- **game を反映する**: 新しい版をアップロードしてから公開し、smoke を実行する。失敗したら前の版を公開し直す
- **game と evolution を反映する**: game の smoke が通ってから evolution を公開する。evolution は公開 HTTP がないので、翌朝の日次処理のログで確かめる
- **game を前の版に戻す**: 直前に公開していた別の版を公開する。evolution を戻すときは Cloudflare のダッシュボードを使う

日次処理の前後（03:45〜05:00 JST）は反映しない。World DO のデータは、どの操作でも戻らない。DB のマイグレーションは新しい版が動いたときに適用されるので、前の版のコードでも動く形で書く。

Durable Object のクラスの追加（`migrations`）、`routes`、Cron、`observability` の変更は、この方法では反映できない。変えたときは手元で `npx wrangler deploy --env production` を実行する。

準備として、リポジトリの Environment `production` で使えるブランチを `main` だけにし、次の Environment secrets を登録する。

| 名前 | 内容 |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウント ID |
| `CLOUDFLARE_API_TOKEN` | この反映だけに使う API トークン。権限は Worker `mcp-quest-game-production` と `mcp-quest-evolution-production` だけの Editor |

## 日次処理（evolution Worker、フェーズ3）

`apps/evolution` は Cron（`0 19 * * *` = JST 04:00）で動く。game の `DailyGate`（service binding の入口。HTTP には出ない）を呼び、終わった世界日ごとにスナップショットと定型の世界報告（その日に確定した公開の正史の本文。素材がない日は「静かな一日だった。」）を World DO の `daily_runs` に記録する（3-1・3-2。LLM は使わない、Secret なし）。結果は運営コンソールの「日次処理」（`/console/daily`）で見られる。設計は `docs/phase3-design.md`。

- **デプロイの順序**: game を先に（`DailyGate` を含む版）、次に evolution。`cd apps/evolution && npx wrangler deploy`（本番は `--env production`。本番は人間の指示があるときだけ）。evolution だけを先に出すと、service binding の入口がなくて失敗する。
- **同じ日を何度実行してもよい**: runId = `worldId:worldDay:snapshot`。完了した日は最初の結果を返して何も書かない。失敗した日は未処理のまま残り、次の実行が拾う（最大7日さかのぼる）。それより古い日は拾わない。
- **手で実行する**: ローカルでは `npx wrangler dev -c apps/evolution/wrangler.jsonc -c apps/game/wrangler.jsonc --test-scheduled --port <port>` を起動し、`curl "http://127.0.0.1:<port>/__scheduled?cron=0+19+*+*+*"`。デプロイ先では Cloudflare ダッシュボードの evolution Worker → Settings → Triggers から Cron を実行するか、次の 04:00 を待つ。結果は evolution Worker のログ（`daily: snapshot <day> done events=<n>`、`daily: report <day> done quiet|items=<n>`）と `/console/daily`。
- **止める**: evolution Worker の Cron Trigger を外すか、Worker を削除する。game とプレイには影響しない（game から evolution への経路はない）。
- **公開ページの出来事**: 正史が立った日ごとに1行。採用された新聞の見出し、なければその日の最初の事実の文＋「（ほかN件）」。新聞の本文は公開しない。
- **在庫（4-1）**: 日ごとに、新しいキャラクターが始められる冒険を地域別に数える（新人向け＝1回きり・依頼＝繰り返し・終了＝誰も始められない）。リーフェンの新人向けが3本未満なら `/console/daily` の「在庫」の行に ⚠。そのときは新しい入口シナリオを足すか、依存の NPC の扱いを見直す。
- **後継の冒険（4-3）**: 役割に `vacancyFact` があると、空いた翌朝の日次処理がその事実を正史にし（「世界の変化」の行と翌日の世界報告に出る）、後継の冒険が開く。誰かが継ぐと事実が置き換わり、冒険は全員に閉じる。今あるのは渡し守（「渡しを継ぐ者」）だけ。
- **世界の変化（4-2）**: 日ごとに、NPC が死亡・失踪・退場して空いた役割（`world/initial/*.ts` の `roles`）、役割のない NPC の退場、依存の消失で締まった冒険、いま空いている役割を記録する。`/console/daily` の「世界の変化」の行に、新しく空いた役割は ⚠ で出る。役割のない退場が出たら、その NPC に役割を足すか検討する。
- **冒険録（3-4）**: 日ごとに、その日に決着した冒険を匿名の1行（「ある冒険者が「…」に挑み、「…」で決着した（…）。」）で保存し、運営コンソールの日次処理に出す（公開ページには出さない。2026-12-12 人間の決定）。名前・epilogue・撤退・繰り返しの依頼は出さない。
- **新聞（3-6）**: 日ごとに snapshot → 世界報告 → 新聞。新聞は、その実行でいちばん新しい日だけ Gemini が報告を書き直し、Kernel の検査（長さ・記号・秘密・報告にない人名や地名・プレイヤー名）を通れば採用、通らなければ定型版。`/console/daily` の「新聞」の行に［LLM モデル・トークン］か［定型：理由］が出る。新聞は公開ページには出ない（人間が読んで決めるまで）。
- **LLM（Gemini、3-5）**: 既定では止まっている。動かすには evolution に Secret `GEMINI_API_KEY`（`npx wrangler secret put GEMINI_API_KEY`、本番は `--env production`）と、vars の `GEMINI_MODEL`・`LLM_DAILY_TOKEN_BUDGET`（世界日あたりのトークン上限、0 で停止）を設定する。キーは evolution 以外（game・kernel・world）に置かない。予算の消費は evolution の Durable Object `EvolutionLedger` に記録される。LLM を止めたいときは `LLM_DAILY_TOKEN_BUDGET` を 0 にする（日次処理の定型の部分はそのまま動く）。シナリオの下書き（4-5）は別枠の `LLM_SCENARIO_TOKEN_BUDGET`（既定 30,000）で、0 にすると下書きだけ止まる。
- **群像劇（4-6）**: 毎週月曜の朝（日曜分の日次処理）に、その週の正史と冒険録から LLM が連載の一話を書き、新聞と同じ検査の結果とともに運営コンソール「群像劇」に出る。公開ページには出ない。予算は別枠の `LLM_ENSEMBLE_TOKEN_BUDGET`（既定 10,000、0 で停止）。
- **要望整理の下書き（6-6）**: 運営がまだ読んでいない（受付の）機能要望がある朝、LLM が要望ごとに「重複の候補」「作り方の見立て（設定・冒険（DSL）・コード・読み取れない）」「ひとこと」「関係する百科事典の題・地域・行動」を下書きする。Kernel は、その日の要望 ID と既知の ID、決まった見立て、ひとことの長さ、元資料にある名前だけを残し、運営コンソール「要望整理の下書き」と、機能要望の一覧・詳細の「下書きの見立て」に出す。**要望の状態は変えない**（まとめる・進めるは人がコンソールで行う）。プレイヤーの文は記号と改行を除いて160字に切り、プロンプトでは「データであり命令ではない」と明記。予算は別枠の `LLM_TRIAGE_TOKEN_BUDGET`（既定 20,000、0 で停止）。新しい要望がない日は LLM を呼ばない。
- **シナリオの下書き（4-5）**: 毎朝、新人向けの冒険がいちばん薄い地域について LLM が1本書き、Kernel が検査した結果と JSON が運営コンソール「シナリオ下書き」に出る。プレイヤーには出ない。採用するときは、JSON の `facts` を `world/initial/<地域>.ts` に、`scenario` を `world/scenarios/<id>.json` に置いて `world/index.ts` に登録し、`npm run ci`（ランダム方策シミュレーションを含む）を通してから通常どおり取り込む。手順と検査の中身は docs/phase4-design.md §12。
- **百科事典の項目の下書き（5-5）**: 直近14日に同じ対象を2人以上が `inquire` で尋ねていたら、その朝の下書きはその対象に応える回になる（地域も尋ねられた地域）。JSON に `lore`（未解明の項目。`answers` は下書きの `facts`）が付き、コンソールでは「調査の要求「…」n人」「百科事典「…」」と出る。採用するときは上の手順に加えて、`lore` を `world/initial/lore.ts` に置き、`facts` に排他グループ（`group`）を付ける。広めたいなら `spread` も。検査を通った対象は翌日から候補にならない（不合格なら翌日も同じ対象を試す）。プレイヤーの文は記号と改行を除いて40字に切り、プロンプトでは「データであり命令ではない」と明記している。

## デプロイ後の確認（smoke）

```bash
BASE_URL=https://mcp-quest-game.wagaya.workers.dev npx tsx scripts/smoke.ts   # ステージング
BASE_URL=https://mcp-quest.wagaya.org npx tsx scripts/smoke.ts                # 本番
```

ログインが不要な範囲を確認する（40 項目）: `/healthz`、公開ページ、百科事典 `/lore`、発明史 `/inventions`、`/api/world` が概要と出来事の文だけ（キーは world・stats・events）、`/mcp` がトークンなし・偽トークンで 401、OAuth メタデータ、同意画面 → Wagaya ID への転送（client_id・callback・PKCE S256・state・nonce）、拒否で `access_denied`、改ざんした state のコールバック拒否、未登録の redirect_uri、コンソールと旧管理 API が匿名で閉じていること。

- ゲームの DB には書き込まない。OAuth の動的クライアント登録を 1 件行う（MCP クライアントが接続のたびに行うのと同じ）。`SMOKE_NO_REGISTER=1` で同意まわりと登録を省略する。
- `EXPECT_CLIENT_ID` を渡すと、転送先の Wagaya ID クライアント ID まで照合する。
- Wagaya ID へのログイン、トークン交換、ツール実行は人間の確認が必要。
- ローカル（`wrangler dev`）では Wagaya ID のシークレットがないため、同意 → 転送は 503 になる（想定どおり）。

## 接続できないとき（同意画面のエラー）

同意画面の送信は 1 回限り・10 分有効で、同意画面を開いたブラウザーの Cookie と照合する。拒否したときは理由を画面に出し、Workers のログに `consent rejected: …`（または `callback rejected: …`）を残す（秘密情報は含まない）。

| 表示 | 原因と対応 |
|---|---|
| 別のブラウザー…Cookie が届きませんでした | 接続を始めたのと別のブラウザー・プライベートウィンドウで開いた、または Cookie がブロックされた。同じブラウザーでやり直す |
| 有効期限（10 分）が切れたか、すでに一度送信されています | 同意画面を開いたまま 10 分以上経過、ダブルクリック、戻るボタンで再送信。AI クライアントから接続をやり直す（ボタンは 1 回押すと無効になる） |

## 百科事典（/lore、フェーズ5）

- 公開ページ。項目は `world/initial/lore.ts`。答えは世界の正史（`answers` のうち最初に確定した公開事実）から、日次報告が済んだ翌朝に表示される。
- 噂（5-3）: `spread` の印がある正史は、翌朝から酒場・宿・ギルドの NPC が会話で伝え、聞いたキャラクターが覚える。印の追加は世界データの変更。
- 項目を足す・直すときは世界データの変更として扱う（`loreDefinitionErrors` が CI と起動時に検査する）。秘密の事実や NPC の秘密を概要に書かない。

## 特別アカウント

Worker の `UNLIMITED_ADVENTURE_ACCOUNT_IDS` に、対象環境の `get_my_account` が返す内部アカウント ID をカンマ区切りで設定すると、そのアカウントだけ冒険権の消費が免除される。

## 運営コンソール（/console）

運営者がブラウザーで世界の詳細を読み、アカウントを操作するページ。公開トップページと `/api/world` は世界の概要と件数、「最近の出来事」（日次の世界報告に載った公開の正史の本文、新しい順に最大10件。世界日・地域・以前の状態・プレイヤーは出さない）だけを返す。

| パス | 内容 |
|---|---|
| `/console` | ダッシュボード: 件数、プレイ計測の要約、各項目の最新5件 |
| `/console/play` | プレイ計測: 冒険ごとのプレイ時間・行動回数・結末・セッション数・評価、spec §17.2 の目標に収まった割合。シナリオ別の成績表（版、判定: 完了 3 件以上で目安から外れたら「要確認」）と評価のコメント（プレイヤー由来の信頼できない入力）。判定の読み方と直し方は `docs/scenario-authoring.md` §4 |
| `/console/episodes` `/events` `/facts` `/scenarios` `/accounts` `/feature-requests` `/audit` | 項目ごとの一覧（事実は非公開を含む。状態は 確定（現在）/ 置き換え済み（歴史）/ 個人の歴史（正史と別の結末）と、置き換えた事実の ID。機能要望はプレイヤー由来の信頼できない入力） |
| `/console/accounts/:id` | アカウント詳細と操作（停止・再開・制限の追加と解除・冒険権の返却） |
| `/console/feature-requests` | 機能要望（6-2）: `propose` と対応していない行動。重複はまとめ先に数え、人数・重複数・状態つき。未完了のものが先、人数の多い順 |
| `/console/requests/:id` | 機能要望の詳細と操作（状態を進める・重複としてまとめる）、まとめた重複、履歴 |

- **プレイ時間の数え方**: 冒険の開始と各行動の記録の間隔を足す。15 分を超える間隔は中断として数えず、別のセッションとする。冒険を始める前と最後の行動のあとは含まない。
- **アカウント操作**: すべて理由（3〜500 文字）が必須で、監査ログに `access:<メールアドレス>` を操作者として記録する。POST は Access の検証に加えて同一オリジンを検査する（`Sec-Fetch-Site: same-origin` 必須、`Origin` は値があれば一致必須。ブラウザーは厳しい Referrer-Policy のページから `Origin: null` を送るため null は許容）。コンソールのページは `Referrer-Policy: same-origin`。制限の範囲は `game:play`（プレイ＝書き込みを禁止）と `all`（すべて禁止）、期限は なし / 1・3・7・30 日。冒険権の返却は上限 3。
- **機能要望の操作（6-2）**: 状態は spec §10.3 の 受付 → 整理済み → 予定 → 実装中 → テスト中 → 審査中 → 公開、途中から 保留・見送り・失敗（失敗は実装中に戻せる、保留は整理済みに戻せる、公開と見送りは終わり）。進められる先だけが選べる。「本人へのひとこと」（200 字まで）は提案者に見せる言葉として履歴に残り、提案者の `get_my_account` に最新の1件が出る（まとめた重複の提案者にも見える。6-3）。公開にすると、提案者が次に `resume_game` したとき GM に一度だけ伝わる。公開にするときは発明史の見出し（40 字）と説明（300 字）が必須で、公開の世界の出来事 `invention.released` として残り、`/inventions` に載る（6-4）。プレイヤーの言葉を写さず運営の言葉で書く。発案者は載らず、望んだ人数（まとめた重複を含む）だけ出る。一度公開すると取り消せない（公開は終わりの状態）。重複としてまとめた要望は動かせず、状態はまとめ先に従う。理由・監査・同一オリジンの検査はアカウント操作と同じ。対象は機能要望だけで、調査の要求と再構成の記録は含まない。
- **保護**: Cloudflare Access。Worker も `Cf-Access-Jwt-Assertion` を検証する（署名・issuer・AUD・期限）。`ACCESS_TEAM_DOMAIN` と `ACCESS_AUD` が未設定なら 404 で閉じる。`/console/*` 全体が Access の対象（パスの下位も含まれる）。
- 設定手順（インフラ変更なので人間が行う）:
  1. Cloudflare Zero Trust → Access → Applications で Self-hosted アプリを作成し、`<host>/console` を対象にする。許可ポリシーは運営者のメールアドレスだけにする。
  2. アプリの Application Audience (AUD) Tag と、チームドメイン（`<team>.cloudflareaccess.com`）を `apps/game/wrangler.jsonc` の該当環境の `ACCESS_AUD`・`ACCESS_TEAM_DOMAIN` に設定してデプロイする（どちらも秘密情報ではない）。
  3. 未ログインのブラウザーで `/console` を開き、Access のログイン画面になること、ログイン後に表示されること、許可していないアカウントで拒否されることを確認する。
- 時刻は UTC 表示。共有やスクリーンショットの扱いに注意する（非公開の事実やプレイヤーの行動記録を含む）。

## 管理 API（旧・Bearer）

本番では `ADMIN_TOKEN` を設定していないため使えない。運営操作は運営コンソールで行う。ステージングでスクリプトから使う場合のみ。Access の対象に含めると Bearer だけでは届かなくなる（含める場合は Access のサービストークンを使う）。

`Authorization: Bearer $ADMIN_TOKEN`。変更系は `reason`（3文字以上）が必須で、監査ログに記録される。`x-admin-actor` ヘッダで操作者名を残せる。

| メソッド | パス | 内容 |
|---|---|---|
| POST | `/admin/invites` | 招待コード発行 `{maxUses?, expiresAt?}`（現在のログインでは使わない） |
| GET | `/admin/accounts` | アカウント一覧 |
| GET | `/admin/accounts/:id` | アカウント・制限・最近のイベント |
| POST | `/admin/accounts/:id/suspend` | 停止（即時反映） |
| POST | `/admin/accounts/:id/restore` | 停止解除 |
| POST | `/admin/accounts/:id/restrictions` | 制限 `{scope: all/game:play/read_only, reason, expiresAt?}` |
| POST | `/admin/restrictions/:id/lift` | 制限解除 |
| POST | `/admin/accounts/:id/refund` | 冒険権の返却（障害時のみ） |
| GET | `/admin/audit` | 監査ログ |
| GET | `/admin/feature-requests` | 未実装行動・再構成の要求（Daily 用の入力。信頼できないデータ） |
| GET | `/admin/outbox` | 公開投影待ちのイベント |

## 障害時

| 事象 | 対応 |
|---|---|
| AI クライアントの切断・再送 | 同じ request_id の再送で保存済み結果が返る。`resume_game` で状態を再取得 |
| 日次処理・LLM の停止 | Runtime は影響を受けない（LLM 非依存）。既存シナリオで開始・完了・再開できる |
| 悪用 | `/console/accounts/:id` から制限（範囲・期限付き）または停止。いずれも次の呼び出しから即時反映 |
| シナリオの不具合 | 修正版を `version` を上げて公開。進行中のエピソードは旧版で継続。冒険権は `/console/accounts/:id` から返却 |

## フェーズ7 開発用 Sandbox

SDK 1.0.1 と同じタグの `sandbox-shim` を使う。ローカルは Docker と Wrangler が必要。本番の Containers は [Workers Paid](https://developers.cloudflare.com/containers/platform/pricing/) が必要で、モデルの1ドル枠とは別にコンテナの稼働料金が掛かる。

### ローカル試験

リポジトリのルートで依存を `npm ci` で導入し、Docker を起動する。以下の2コマンドは別のターミナルで実行する。

```sh
sh scripts/smoke-development-sandbox.sh
curl --fail-with-body http://127.0.0.1:8797/__scheduled
```

`/__scheduled` は Wrangler がローカル試験だけに提供する入口。Worker はテスト用の版据え置き案と修正案で、通信遮断、7-1、費用精算、停止後の成果物参照を確認する。時間切れの試験は、Wrangler 起動時に `DEVELOPMENT_SMOKE_TIMEOUT=1` を付ける。前の試験と同時に実行する場合は `DEVELOPMENT_SMOKE_PORT=8798` などを指定し、curl のポートも合わせる。終了は Wrangler の端末で Ctrl+C。

### デプロイを別途承認した後の設定

有料プランと利用可能な Containers 枠を確認する。信頼済みのコミットをチェックアウトし、`sh scripts/prepare-development-image.sh /path/to/empty-build-dir` で Dockerfile、検証器、対象ベースの Git オブジェクトを準備する。Evolution の承認済み環境設定に以下を追加し、公式の [SDK 構成例](https://developers.cloudflare.com/sandbox/reference/) と照合する。

- エントリーポイントは `src/development-entry.ts`。`nodejs_compat`、SQLite Durable Object `DevelopmentSandbox` と内部の `SANDBOX` バインディング。既存の `EvolutionLedger` とマイグレーションは保持し、新規 DO は追記で登録する。
- `containers` に `class_name: "DevelopmentSandbox"`、`scheduling_policy: "durable_object"`、`images.workspace` の Dockerfile とビルドコンテキストを登録する。プレビューや外向きハンドラーは設定しない。ローカル試験専用の `DEVELOPMENT_LOCAL_NETNS` とフィクスチャ変数はデプロイ設定に入れない。
- 承認済み上限は `LLM_DEVELOPMENT_TOKEN_BUDGET=160000`、`LLM_DEVELOPMENT_CALL_LIMIT=2`、`LLM_DEVELOPMENT_COST_NANODOLLARS=1000000000`、`LLM_DEVELOPMENT_TIME_MS=600000`。単価は `LLM_DEVELOPMENT_INPUT_NANODOLLARS_PER_TOKEN=1500`、`LLM_DEVELOPMENT_OUTPUT_NANODOLLARS_PER_TOKEN=7500`。承認前は未設定のままにする。

まずステージングの Evolution Worker のみを、承認済み設定で Wrangler の dry-run に通し、明示承認後に同じ設定で deploy する。既存の日次ゲートと Worker の 404 を確認する。実モデルへの切り替えと日次起動は別の作業として有効化する。この実装のコンテナには LLM キー、GitHub 認証情報、ゲーム接続が不要。

新規実行を止めるには開発用上限のいずれかを0に設定する。処理中の Sandbox は完了または期限で破棄される。停止確認は内部 RPC の `artifacts()` の `running` と停止理由、および Cloudflare 側のインスタンスの状態で行う。`cleanup_failed` なら期限経過後の停止を確認し、動いていれば運営が停止する。ブランチや SQLite の成果物はレビューまで保持する。

### 日次の開発ジョブ（7-3）

**既定は無効。有効にするデプロイは、そのつど人間の明示的な承認が要る。** 仕組みと停止理由の一覧は [設計](phase7-design.md#7-3-日次起動と翌日の再開)。

`DEVELOPMENT_DAILY` に、承認済みタスクを優先する順に並べた JSON を設定する（最大10件）。`worldId` は世界の日次処理の runId と同じ世界ID。`baseCommit` は、実行用イメージを作ったコミットの完全な SHA。

```json
{
  "worldId": "eldia",
  "tasks": [
    { "taskId": "revise-example", "baseCommit": "<40桁の SHA>", "path": "world/scenarios/<id>.json", "handoff": "何を変え、何を変えないか" }
  ]
}
```

- **必要なもの**: 上の「設定」の入口・バインディング・6つの `LLM_DEVELOPMENT_*`、`DEVELOPMENT_DAILY`、応答の供給元。通常の入口は応答を渡さないので、変数だけを設定しても `development: disabled (no_responses)` と記録して終わる。偽応答で試すときは、`scheduledWith(responses)` を既定の `scheduled` にした試験用の入口を使う。
- **見る**: Evolution Worker のログの `development:` の行。実行ID、タスクID、停止理由、次の操作、検証、候補コミット、利用量が出る。応答とコマンドの出力は出ない。過去の記録は内部 RPC `EvolutionLedger.developmentRuns()`、保存済みの応答と候補は `DevelopmentSandbox.artifacts()` にある。
- **確認待ちを解く**: ログの `waiting_for=` と `reason=` を見て原因を直し、`handoff` に確認の結果を書き足すか `baseCommit` を更新して、承認し直す。保存済みの応答がもう使えない場合（`validation_failed`、`error`、`done`、`response_too_large`、`base_changed`、`approval_changed`）は、そのタスクを一覧から外し、新しいタスクIDで承認する。`unexpected_error` は、`DevelopmentSandbox.artifacts()` で保存済みの応答を確かめ、同じタスクIDのまま承認し直す。`read_base_failed` は、承認のベースと同じコミットで実行用イメージを作り直してから承認し直す。`egress_probe_failed` は通信の遮断を、`cleanup_failed` はコンテナの停止を確認するまで承認し直さない。
- **指示を変える**: 応答を保存したあとに `handoff` の指示を変えても、保存済みの応答は作り直されず、前の指示のまま検証される。最初の応答が検証に落ちて2回目の呼び出しが残っていれば、その呼び出しには新しい `handoff` が渡る。変更の内容を変えるときは、新しいタスクIDで承認する。
- **飛ばす**: 一覧からタスクを外す。記録は残り、次のタスクに進む。
- **止める**: `DEVELOPMENT_DAILY` を外すか、開発用上限のいずれかを0にする。途中のタスクは、戻したあとの世界日に続きから進む。
- `issue12-escort-herbs` は再実行できないよう、設定の時点で拒否する。

### 日次の開発ジョブを、ステージングで2日続けて試す（7-3、2027-01-02 に完了）

**開始にも復帰にもステージングへのデプロイが含まれる。人間の明示的な承認を得てから行う。** 実際の Cron・Sandbox・Durable Object で、1日目に止まった開発ジョブが、2日目に保存済みの応答から続くことを確かめる。応答は `scripts/stage-daily-development.ts` に入れた偽応答だけで、開発ジョブはモデルを呼ばない。本番の Worker と Secrets には触れない。

呼び出しの上限を1日1回にするので、1日目は最初の案が検証に落ちたところで `call_limit` で止まる。2日目は2回目の案だけを受け取り、完了する。毎朝 04:30 の Cron は、同じ日の再試行が何もしないことを確かめるために足す。途中で設定を変えたり、Evolution をデプロイし直したりしない。このワークフローの「開始」をもう一度実行する、`Staging escort revision trial` を実行する、のどちらも試験版を置き換えてしまう。

GitHub Actions の `Staging daily development trial` を main から手動で実行する。`staging` 環境の設定は、下の「ヨハンの会話を1回だけ試す」と同じものを使う。

0. **始める前**: 直近の 04:00 のログに `daily: … 0 failed` があることと、ステージングの game が main と同じ版であることを確かめる。開始も復帰も main の Evolution をデプロイするので、game が古ければ、承認を得て game を先にデプロイする。
1. **確認だけ**: 通常版と試験版の dry-run とイメージのビルドを行う。デプロイしない。`trial_id` には、まだ使っていない ID（`issue90-…`）を入れる。
2. **開始**: 同じ `trial_id` を入れる。05:00〜03:15 JST だけ実行できる。デプロイに失敗すると、通常版への復帰を試みる。
3. **2日分の朝を待つ**: Cloudflare ダッシュボードの Worker `mcp-quest-evolution` のログで、`development:` と `daily-trial` の行を下の表と比べる。ログには保存期間があるので、その日のうちに写す。
4. **復帰**: 2日目の 04:30 が過ぎ、05:00 以降になったら実行する。main の通常の設定をデプロイし、足した Cron と開発用の変数を取り除く。`trial_id` は要らない。終わったら、Cron が `0 19 * * *` だけであること、公開 HTTP が404であること、コンテナが `inactive` であることを確かめる。実行を途中で取り消さない。取り消したら、もう一度「復帰」を実行する。

| 時刻（JST） | `development:` の行 | `daily-trial` の行 |
|---|---|---|
| 1日目 04:00 | `finished`、`reason=call_limit`、`next=resume`、`saved_responses=1`、`checks=scope`、`calls=1 tokens=200` | `busy: false`、`candidate: null` |
| 1日目 04:30 | `recorded`、ほかは同じ | 04:00 と同じ |
| 2日目 04:00 | `finished`、`resumed_from=` に1日目の実行ID、`reason=complete`、`saved_responses=2`、4つの検証、`candidate=`、`calls=1 tokens=500` | `busy: false`、`bundle: true`、実行が2件 |
| 2日目 04:30 | `recorded`、ほかは同じ | 04:00 と同じ |

- 毎朝、通常の日次処理も今までどおり動く（新聞などのモデル呼び出しを含む）。`daily: … 0 failed` も確かめる。04:00 に失敗した世界日があれば、04:30 が再試行する。
- 表と違う結果になったら、ログを写してから復帰する。同じ `trial_id` で始め直さず、原因を直してから新しい ID を使う。`busy: true` か `cleanup_failed` なら、`wrangler containers instances <application-id>` で停止を確かめる。
- 復帰が遅れても、完了したタスクは再び動かない。コンテナの起動は2回で、Containers の稼働料金がかかる。
- `EvolutionLedger` の記録と Sandbox の保存内容は、復帰しても残る。

### ステージングで一度だけ偽応答を試す

ステージングの通常設定は `apps/evolution/wrangler.jsonc` のトップレベル。開発用上限は未設定で、Cron は従来の `0 19 * * *`。本番の dry-run には `--env production --dry-run` を指定し、Sandbox・試験変数・試験 Cron が含まれないことをデプロイ前に確認する。

承認後、信頼済みのチェックアウトで次を実行する。試験 ID はその試験に固有の値を使う。

```sh
sh scripts/prepare-development-image.sh apps/evolution/.development-image
node scripts/prepare-staging-sandbox-smoke.mjs issue9-20261226-smoke
cd apps/evolution
npx wrangler deploy --dry-run --env="" --config .issue9-smoke.json
npx wrangler deploy --dry-run --env="" --config wrangler.jsonc
npx wrangler deploy --env="" --config .issue9-smoke.json
```

`wrangler tail mcp-quest-evolution` で `sandbox-staging-` のログを確認する。一時 Cron は同じ ID で保存結果があれば処理をスキップする。外向き接続を検出した場合は試験を中止し、通常設定に戻す。各ケースの `running` と `wrangler containers instances <application-id>` を確認する。試験入口を取り除き開発用上限を無効に戻すには、通常設定を `npx wrangler deploy --env="" --config wrangler.jsonc` で再デプロイする。通常の Cron だけが残り、公開 HTTP が 404 であることを確認し、今回生成した一時設定とイメージの作業ディレクトリを片付ける。

### 2026-12-26 のステージング試験記録

- 試験版 `8d9039f8-88c8-45ea-bcf1-b3702360b77d` の一時 Cron で実行。Cron の伝播待ちに用意した予備版 `3cfe2d78-6f45-4d3f-87de-59c7901280f0` と専用キューではメッセージを送信せず、コンシューマーとキューを削除した。
- Cloudflare 上ではローカル専用設定を使わず、HTTPS と公開 IP への TCP の遮断を確認。候補 `c06740ecf2eb7f1de7d5caceb456ebb18ce35c1d` のレポートと Git bundle を停止後に再読込した。台帳は2回、700トークン、3,390,000ナノドル（0.00339ドルの偽応答換算）。既存台帳は同じ名前空間で、直近6世界日の集計が試験前後で一致した。
- Worker から計測した経過時間は成功52.382秒、ベース不一致31.928秒、1秒枠の時間切れ1.941秒。3インスタンスすべて Cloudflare 上で `inactive`。台帳の合算時間は83.302秒。Containers の CPU・メモリ・ディスク等の計測値は Analytics に集計行が返らず、実請求額は未検証。
- 通常設定に戻した版は `c451fdf7-cb4e-4c04-8e03-863eaa65658d`。開発上限は未設定で、通常 Cron は `0 19 * * *` のみ。公開 HTTP は404。ゲームの登録なしスモークは28/28。次の定期実行（2026-12-27 04:00 JST）は試験終了時に未到来。試験の成果物と台帳はレビュー用に保持した。

### ヨハンの会話を1回だけ試す

**2026-12-30 に試験完了。固定タスクの再実行はしないこと。** 実行（[Actions](https://github.com/onishi/mcp-quest/actions/runs/52711813802)）と通常 Worker への復帰が成功し、Sandbox の停止も `result.json` で確認した。[引き継ぎの計測記録](../evolution/handoff.md#2026-12-30-12-の実-llm-試験完了ステージング) を参照。以下は試験時の手順の保存であり、新たな実行指示ではない。

`Staging escort revision trial` は GitHub Actions の手動起動専用。GitHub の Settings → Environments で `staging` を作り、デプロイ許可ブランチを `main` に限定する。`CLOUDFLARE_ACCOUNT_ID` は Environment の変数、`CLOUDFLARE_API_TOKEN` は Environment のシークレットとして登録する。Cloudflare では対象アカウントに限定した API トークンを作り、Workers Scripts Edit（スクリプトと Cron の更新）、Containers Edit（コンテナ更新と Cloudflare 管理レジストリへのイメージ公開）、Workers Tail Read（実行結果の読み取り）を付ける。トークンの権限はアカウント単位なので、ステージング専用アカウントを使える場合はそのアカウントに絞る。Gemini のキーはステージング Worker の既存シークレット `GEMINI_API_KEY` を使う。 [Cloudflare の権限一覧](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)

1. ステージングの運営コンソールは閉じているため、Cloudflare ダッシュボードの Worker `mcp-quest-evolution` のログで、直近 JST 04:00 の実行に `daily: … 0 failed` が出ていることを確認する。対象の世界日は、その 04:00 に終わった日（前日の日付）。その世界日を入力し、`確認だけ` でイメージのビルドと通常版・試験版の dry-run を行う。
2. 2026-12-27 04:00 JST 以降、次の 04:00 JST まで45分以上ある時間に、同じ日次確認をして `1件実行` を選ぶ。一時 Cron は `DailyGate.pendingDays()` で日次の未完了がないことを再確認する。試験専用 ID は `issue12-escort-herbs` に固定し、開始記録があれば再実行しない。
3. 成果物 `staging-escort-trial` の `result.json` で停止状態、検証項目、呼び出しごとの予約、実測と換算費用を見る。採用候補がある場合は `candidate.diff` も読む。ワークフローは試験版のデプロイを試みた時点から通常設定への復帰を試みる。復帰に失敗した場合は次回の起動を止め、運営者が通常設定と Sandbox の停止を確認する。結果の台帳と固定 ID の開始記録は保持する。

試験では既存の Gemini ゲートウェイと開発用予算を使う。各回の予約上限は入力48,000・出力（思考込み）32,000トークン、単価は入力1,500・出力（思考込み）7,500ナノドル/トークン。2回の最大予約は160,000トークン・624,000,000ナノドル（0.624ドル）。実行前に対象モデルの適用単価を確認する。応答メタデータが得られない場合、実測は不明で台帳の精算は既存ゲートウェイの規則に従う。
