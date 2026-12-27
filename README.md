# MCP Quest

> 一日一話、あなたの冒険が世界の歴史になる。

ChatGPT・Claude などの対話AIを GM として、リモート MCP 経由で同じ世界に参加する永続型・非同期のファンタジーTRPG。
仕様は [`spec.md`](spec.md) を参照。

**ゲームを実行するのはプログラム。ゲームを進化させるのはAI。** プレイ中の運営側 LLM 呼び出しはゼロ（LLM-Free Runtime）。判定・状態・報酬はすべてサーバー（World Kernel）が確定する。

## 現在の状態（MVP 開発中 / v0.1.0 に向けて）

| 範囲 | 状態 |
|---|---|
| Player MCP 16ツール（stateless Streamable HTTP） | 実装済み。本番で稼働 |
| OAuth ゲートウェイ（DCR + PKCE、上流は Wagaya ID） | 招待なし、初回ログインでアカウントを作成 |
| World Durable Object + SQLite、イベント・receipt・outbox | 実装済み |
| 冒険権（1日1回付与・最大3・JST 4:00 境界） | 実装済み |
| キャラクター | 1アカウント2人まで（2人目は冒険を1つ終えてから。冒険権と同時進行の冒険1つは共有。2人目は1人目が遊んだシナリオを遊び直せる） |
| Scenario DSL（スキーマ・コンパイラ・実行器） | 実装済み |
| シナリオ | 20本（ゴブリンたちの村 / 消えた薬草採り / 最後の一杯 / 夜になると光る古井戸 / 嘘つきの商人 / 鐘の鳴らない教会 / エレナの禁術 / ゴルドの友の足跡（続編。「最後の一杯」の結末で開く） / 丘の上の遺跡の扉（続編。「夜になると光る古井戸」の結末で開く） / 鉱山の糸（後日談。「ゴブリンたちの村」の結末で開き、入れ替わりに「ゴブリンたちの村」は閉じる） / 護衛依頼3本（定型。何度でも受けられ、世界の事実を変えない） / ヴァイデへの郵便馬車（2つめの地域「宿場町ヴァイデ」を開く） / 問屋の裏帳簿・抜かれる杭（ヴァイデの入口。郵便馬車の決着で開く） / 増水の夜（後日談。「抜かれる杭」の結末で開く） / ヴァイデの護衛依頼3本（定型。郵便馬車の決着で開く）） |
| 共有世界 | 「嘘つきの商人」の決着を全プレイヤーで共有 |
| 百科事典 `/lore` | 土地の伝承と、冒険で確定した答え（未解明の謎は題と概要だけ。古井戸の光・遺跡の由来は冒険の結末と手がかりで決まる。プレイヤーが `inquire` で尋ねた対象は、LLM の下書きを人が採用して項目になる） |
| 発明史 `/inventions` | プレイヤーが `propose` で望んだ仕組みのうち、運営が作って公開したもの（運営の言葉で載せ、発案者は匿名。望んだ人数だけ出す） |
| 運営コンソール `/console`（Cloudflare Access） | ダッシュボード、プレイ計測、冒険・イベント・事実・アカウント・監査。アカウント操作（停止・制限・返却、監査付き）。機能要望の整理（状態・重複のまとめ、LLM による整理の下書きは参考のみ） |
| LLM 非依存の機械的検査（CI） | 実装済み |
| 実機の Claude での接続（M02） | 確認済み（2026-11-25、ステージング）。ChatGPT は未検証 |
| 人間によるプレイテスト（M15） | 1回実施。改修後の複数人テストは未実施 |

公開 URL: https://mcp-quest.wagaya.org （MCP は `/mcp`）。詳細な進捗と次の作業は [`ROADMAP.md`](ROADMAP.md)、作業の引き継ぎは [`evolution/handoff.md`](evolution/handoff.md)。

## 構成

```text
apps/game/              Cloudflare Worker: MCP endpoint, OAuth, World DO, 運営コンソール, 公開ページ（トップ・百科事典）, 日次コマンドの入口 DailyGate
apps/game/public/       タイトルロゴ、リンクプレビュー画像（og-image.jpg）、favicon・touch icon（Workers static assets）
apps/evolution/         Cloudflare Worker: 日次処理（Cron、JST 04:00）。唯一の運営側 LLM 起点（3-5 以降。3-1 は LLM なし）
packages/kernel/        World Kernel（状態・ルール・コマンド処理）。LLM なし・ネットワークなし
packages/scenario-dsl/  Scenario DSL のスキーマ・コンパイラ・実行器
world/                  初期世界（エルディア。地域ごとのファイル: リーフェン村 / 宿場町ヴァイデ、百科事典の項目 lore.ts）とシナリオ JSON
tests/                  unit / security / simulation
scripts/                LLM 非依存チェック、シナリオ検証、E2E スモーク
docs/                   MCP 契約、Scenario DSL、運用
```

## 開発

Node.js 22 以上。

```bash
npm install
npm run ci            # typecheck + LLM-free check + scenario compile + tests

# ローカル起動（wrangler dev。KV/DO はローカルで模擬される）
echo 'ADMIN_TOKEN=dev-admin-token' > apps/game/.dev.vars
npm run dev           # http://127.0.0.1:8787

```

### 遊び方

1. MCP クライアントに `https://mcp-quest.wagaya.org/mcp` を追加する。
2. 「Wagaya ID で MCP Quest に接続」を押してログインする。初回はゲームアカウントが自動で作られる。
3. AI に「冒険を始めたい」と話しかける。サーバー指示（GM 指針）に従い `resume_game` → `create_character` → `get_adventures` → `start_adventure` → `get_actions` / `act` と進む。

Claude 等の実クライアントから接続するには公開 HTTPS の URL が必要（デプロイ手順は [`docs/operations.md`](docs/operations.md)）。

## ドキュメント

- [`docs/mcp-contract.md`](docs/mcp-contract.md) — ツール・行動・エラー契約
- [`docs/scenario-dsl.md`](docs/scenario-dsl.md) — シナリオの書き方と検証項目
- [`docs/scenario-authoring.md`](docs/scenario-authoring.md) — シナリオの企画とチェックリスト、成績表の読み方
- [`docs/phase2-design.md`](docs/phase2-design.md) — フェーズ2の設計と決定事項
- [`docs/phase3-design.md`](docs/phase3-design.md) — フェーズ3の設計（世界の日次処理と新聞・冒険録の公開）
- [`docs/phase4-design.md`](docs/phase4-design.md) — フェーズ4の設計（世界の変化に応じた冒険の再構成と在庫管理）
- [`docs/phase5-design.md`](docs/phase5-design.md) — フェーズ5の設計（冒険の結末による世界設定の確定と知識の伝播）
- [`docs/phase6-design.md`](docs/phase6-design.md) — フェーズ6の設計（プレイヤーの機能要望の整理と発明史への掲載）
- [`docs/phase7-design.md`](docs/phase7-design.md) — フェーズ7の設計（日次のシナリオ改訂・検証と下書き PR の作成）
- [`docs/operations.md`](docs/operations.md) — デプロイ、運営コンソール、障害時の対応
- [`AGENTS.md`](AGENTS.md) — AI 開発エージェント向けの規約
