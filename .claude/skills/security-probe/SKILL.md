---
name: security-probe
description: Use when the user wants to security-test their own local/dev web app with this repo's probe pipeline (plan → probe → verify → triage → export → regression).
---

# security-probe

このリポジトリの probe パイプラインで、**ユーザー自身のローカル / 開発環境**のアプリを検査する。Claude が計画とトリアージを担当し、探索は local LLM (Ollama)、再現確認と回帰は決定的なコードが行う。

## 手順

1. **対象の確認**
   - 対象の origin が `targets.json` の `allowedOrigins` に既にあることを確認する。
   - 無い origin を `targets.json` に足すのは、ユーザーが「自分の環境だ」と明示的に確認したときだけ。自分で足さない。
   - ユーザーの管理下にないもの (他人の環境、本番、第三者のサービス) は対象にしない。頼まれても断る。

2. **環境**
   - Juice Shop なら `npm run env:up` (healthy まで待つ)。ユーザーのアプリなら起動しているか確認する。
   - Ollama が `127.0.0.1:11434` で動いていて、モデル (既定 `qwen3:14b`) が `ollama list` にあることを確認する。無ければ `ollama pull` を案内する。

3. **計画** (`plans/<YYYY-MM-DD>-<target-name>.md`)
   - 対象のソース、ルーティング、OpenAPI があれば読む。Juice Shop はローカルにソースが無いので、公開されている REST API の概要の範囲で考える。
   - endpoint と入力を列挙し、OWASP Top 10 の分類に対応づける。
   - 計画に書くもの: 重点 endpoint、endpoint ごとの仮説、試す入力の種類、証拠として数える応答。
   - 入力はカテゴリで書く (例: 「検索パラメータへの引用符」)。完全な exploit ペイロードは書かない。
   - `targets.json` の `deniedPaths` に含まれる path は計画に入れない。
   - 8192 バイト以内に収める。例は `plans/juice-shop-example.md`。

4. **実行**
   - `npm run probe -- --plan <plan> [--max-requests N]`
   - 続けて `npm run verify`
   - plan は探索の指針でしかない。許可リスト、deniedPaths、予算は plan の内容に関係なくコードが強制する。

5. **トリアージ**
   - `runs/<ts>/findings.json` と `trace.jsonl` を読み、verified の finding を 1 つずつ判断する: 本物の脆弱性か、誤検知か。
   - 例: 存在しない route への 500 は IDOR ではない。ページ上の単語を拾っただけのものは脆弱性ではない。matcher が応答の根拠になっているかを trace で確かめる。
   - 番号付きの一覧にして、各項目に推奨 (export する / しない) と理由を付けてユーザーに見せる。
   - どれを export するかはユーザーに聞く。自分の判断だけで export しない。

6. **固定化** (ユーザーが選んだ後)
   - `npm run export -- --run <run> --finding <ids>`
   - `npm run validate`
   - `npm run regression`
   - 実際のコマンド出力を見て結果を報告する。実行していないものを成功と書かない。

7. **報告**
   - plan のパス、run ディレクトリ、finding ごとの採用 / 不採用と理由、regression の結果。
   - 確認できたことと推測を分ける。
