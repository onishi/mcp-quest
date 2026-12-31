# フェーズ7 7-4 — 検証済みの候補を下書き PR にする

7-1〜7-3 が残した候補を、人がレビューする下書き PR に変える処理。位置付けは [フェーズ7設計](phase7-design.md) の 7-4。

**実際の GitHub への書き込みは、まだ一度も行っていない。** 自動テストは偽の GitHub API で確かめている。実際の資格情報を使う試験は、そのつど人間の明示的な承認が要る。

## 分け方

| 部分 | すること | 持つ権限 |
|---|---|---|
| `DevelopmentSandbox`（7-2、7-3） | 候補を作り、検証する | 外向き通信なし。GitHub の資格情報なし |
| `scripts/revision-candidate.ts` | 保存された結果を信用せず、信頼済みのチェックアウトで検証し直す | ネットワークを使わない。資格情報を受け取らない |
| `scripts/revision-publisher.ts` | 作業ブランチと下書き PR を作る | GitHub の資格情報を持つ唯一の部分 |

`scripts/publish-scenario-revision.ts` が、後ろの2つを順に呼ぶ。Worker、Cron、GitHub Actions からは呼んでいない。自動で起動するには、CI の権限か Secrets の変更が要るので、別に人間が決める。

## 使い方

`main` の最新のコミットを、変更のない状態でチェックアウトし、依存を `npm ci` で導入する。履歴に承認時のベースが要るので、浅いクローンは使わない。

- `TASK.json`: 人が承認したタスク。`DEVELOPMENT_DAILY` の `tasks` の1件と同じ形
- `RESULT.json`: 内部 RPC `DevelopmentSandbox.artifacts()` の結果。`validation.bundle` を含む全体

```sh
node --import tsx scripts/publish-scenario-revision.ts TASK.json RESULT.json
```

これは確認だけ。資格情報を使わず、GitHub に接続しないで、作る予定のブランチ名と PR の本文を出す。

承認を得たあとの公開では、`EVOLUTION_GITHUB_TOKEN` を環境変数で渡し、書き込み先を指定する。

```sh
node --import tsx scripts/publish-scenario-revision.ts TASK.json RESULT.json --publish OWNER/REPO
```

資格情報は、対象のリポジトリ1つだけの、期限の短い fine-grained token にする。権限は Contents と Pull requests の読み書きだけ。Workflows、Administration、Secrets の権限は付けない。`main` は保護ブランチにして、この資格情報では書き込めないようにしておく。処理は最初に環境変数から取り除くので、git や検証器には渡らない。ログには停止理由のコードだけを出し、GitHub の応答、URL、資格情報は出さない。

## 公開の前に確かめること

1. 結果が `complete` で、4つの検査（`scope`、`version`、`compile`、`reachability`）がすべて済んでいる。タスクID、ベース、パスが承認と同じ。
2. 承認時のベースが今のチェックアウトの履歴にあり、対象のシナリオがそのときから変わっていない。
3. Git bundle の中身が、報告された候補と同じコミットで、承認時のベースの直後の1コミットである。
4. 候補を承認時のベースで 7-1 の検証器に通す。対象以外のファイルを変えていれば、ここで止まる。
5. 最新のベースに対象のシナリオだけを載せ直し、もう一度検証器に通す。GitHub に作るのはこの内容で、GitHub が返した blob と tree の SHA が検証したものと違えば止まる。

検証したベースと GitHub の `main` が違えば止まる。ブランチを書く直前にも確かめる。

## 同じ PR に戻る仕組み

- ブランチ名は `evolution/<タスクIDの読める部分>-<タスクIDのハッシュ>`。コミットの内容と日時はベースと候補だけで決まるので、同じ入力なら同じ SHA になる。
- 通信が切れて結果が分からなくなったら、同じコマンドをもう一度実行する。途中まで進んでいれば、そのブランチと PR から続ける。
- `main` が進み、対象のシナリオが変わっていなければ、チェックアウトを更新して実行し直す。同じブランチにコミットを積み、PR の本文を新しい検証結果に替える。force push はしない。
- 新しい PR は、世界日（JST 04:00 区切り）ごとに1件まで。採用も1日1件までで、これはマージする人が守る。

## 止まる理由

| コード | 意味 | 次の操作 |
|---|---|---|
| `unverified` | 検証が終わっていない | 開発ジョブの記録を見る |
| `approval_mismatch` | 承認と結果が別のタスク、ベース、パス | 正しい組み合わせで渡す |
| `checkout_dirty` | チェックアウトに変更がある | 変更のない `main` で実行する |
| `base_unavailable` | 承認時のベースが履歴にない | 完全なクローンで実行する |
| `base_conflict` | 対象のシナリオが承認のあとに変わった | 人が判断し、新しいタスクIDで承認し直す |
| `bundle_invalid`、`validation_failed` | 候補が報告と違う、または検証に落ちた | 公開しない。開発ジョブの成果物を調べる |
| `validator_interrupted` | 検証器が途中で止まった | もう一度実行する |
| `base_moved` | 検証のあとに `main` が進んだ | チェックアウトを更新してもう一度実行する |
| `content_mismatch` | GitHub の内容が検証したものと違う | 公開しない。原因を調べる |
| `daily_limit` | 同じ世界日に別のタスクの PR がある | 次の世界日まで待つ |
| `already_decided` | PR が閉じられたか、マージされた | 人の判断が済んでいる。作り直さない |
| `in_review` | PR が下書きでなくなった | 人のレビュー中なので、自動では変えない |
| `branch_changed`、`branch_taken` | ブランチか PR に人の変更がある | 人が続ける |
| `github_unreachable` | 通信が切れた。書き込みは済んでいるかもしれない | もう一度実行する |
| `usage`、`input_invalid`、`target_invalid`、`credential_missing` | 引数、入力ファイル、書き込み先、資格情報のどれかが正しくない | 上の「使い方」に合わせる |
| `github_<番号>` | GitHub が拒否した | 資格情報の権限と期限、GitHub の状態を確かめる |

## PR に書くこと

対象、版、ベース、検証結果と警告、未検証の項目、承認時の指示、利用量、次の操作。承認時の指示と警告はコードブロックに入れ、書式や宛先として働かないようにする。CI の結果、改訂前の版で始めた冒険の継続、文章と遊びやすさは「未検証」に残し、レビューする人が確かめる。

公開リポジトリでは PR の本文も公開される。`handoff` に個人の情報や秘密を書かない。
