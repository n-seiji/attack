---
name: security-probe
description: Use when the user wants to security-test their own local/dev web app with this repo's probe pipeline (plan → probe → verify → triage → export → regression).
---

# security-probe

このリポジトリの probe パイプラインで、**ユーザー自身のローカル / 開発環境**のアプリを検査する。エージェントが計画とトリアージを担当し、探索は local LLM (Ollama)、再現確認と回帰は決定的なコードが行う。

## 認証・状態遷移を検証する場合

- 認証情報を扱う場合は `npm run scenario -- --plan <scenario.yaml> [--target <origin>] [--evidence <evidence.json>]` を使う。Ollamaは不要。
- 既存のprobeとplan-onlyは計画、header、応答本文をtraceへ保存する。認証付きシナリオをprobeへ流さない。
- `scenarios/` の例はローカルlab用の合成データ。実サービスのAPI、テストアカウント、既知リソースID、失効仕様を確認し、対象用のYAMLをGit管理外のplansへ作る。
- 秘密値は環境変数から渡す。計画へ秘密値を直接書かない。Nodeの `--env-file` を使う場合はファイルを本人だけが読める権限にする。
- 各段階の期待値が成立した場合だけ次へ進む。失敗・未確認で停止した段階と、後処理の結果をそれぞれ確認する。
- 復旧手続きは実際に演習して記録した証跡JSONを渡す。付属sampleの成功を実演習の成功と報告しない。
- 可用性の例はloopback限定の低レート検査。監視値の閾値と回復確認を含める。大規模DDoS耐性の検証とは報告しない。
- 結果の `scenario.json` と `report.md` はruns内に保存される。期待値判定・検知未確認・後処理を分けて報告する。実行結果、envファイルはcommitしない。

## 手順

1. **対象の確認**
   - 対象の origin が `targets.json` の `allowedOrigins` に既にあることを確認する。
   - 無い origin を `targets.json` に足すのは、ユーザーが「自分の環境だ」と明示的に確認したときだけ。自分で足さない。
   - ユーザーの管理下にないもの (他人の環境、本番、第三者のサービス) は対象にしない。頼まれても断る。

2. **環境**
   - Juice Shop なら `npm run env:up` (healthy まで待つ)。ユーザーのアプリなら起動しているか確認する。
   - Ollama が `127.0.0.1:11434` で動いていて、`src/constants.ts` のモデルが `ollama list` にあることを確認する。無ければ `ollama pull` を案内する。

3. **計画** (`plans/<YYYY-MM-DD>-<target-name>.md`)
   - 対象のソース、ルーティング、OpenAPI があれば読む。Juice Shop はローカルにソースが無いので、公開されている REST API の概要の範囲で考える。
   - endpoint と入力を列挙し、OWASP Top 10 の分類に対応づける。
   - 先頭の YAML front matter に、必ず実行する request を `requests` 配列で書く。各要素は `method`、`path`、必要なら `headers` と `body` を持つ。body には Content-Type header が必要。
   - front matter の後に、重点 endpoint、endpoint ごとの仮説、試す入力の種類、証拠として数える応答を書く。
   - 本文の入力はカテゴリで書く。front matter には、そのカテゴリを検査するための具体的なrequestを書く。
   - baseline、異常入力、method差分など、完了を保証したい検査はすべて front matter に含める。LLM の自由探索だけに任せない。
   - `targets.json` の `deniedPaths` に含まれる path は計画に入れない。
   - 上限は `src/constants.ts` の `PLAN_MAX_BYTES`。例は `plans/juice-shop-example.md`。

4. **実行**
   - `npm run probe -- --plan-only --plan <plan> [--max-requests N]` で計画のrequestsだけを順に実行する。Ollamaは不要で、run内にreport.mdを自動生成する。
   - 続けて `npm run verify`
   - 応答を読んで次の計画を作り、同じコマンドで実行する。自由探索が必要な場合だけ --plan-only を外す。
   - 429応答では `Retry-After` に従って次の必須 request を待つ。同じ request は再試行しない。
   - 許可リスト、deniedPaths、予算は plan の内容に関係なくコードが強制する。

5. **レポート**
   - `trace.jsonl` と `findings.json` を読み、次の3点を短い Markdown に書く: 応答差があった試行、結果に寄与しなかった試行、応答を根拠にした未検査の仮説。
   - `bun run report:run runs/<ts> <所見.md>` を実行する。所見を省略してもよいが、反復計画を作るときは省略しない。
   - 生成された `runs/<ts>/report.md` で、全 request の method、path、計画由来か AI 追加か、status、応答時間、redirect 先または応答種別を確認する。
   - 所見ファイルと生成された report は実行結果であり commit しない。

6. **次回計画** (追加検査を行う場合)
   - `report.md` の「次回計画の材料」を入力として、新しい plan を作る。
   - 実行済みと同一の method・path、拒否・失敗済みの path は入れない。query や header だけを無意味に変えた再試行もしない。
   - 各 request は、今回の具体的な応答差から導いた未検査の仮説に対応させる。根拠のない endpoint 列挙や crawl はしない。
   - 新しい plan も手順3と同じ guard と上限に従う。実行後は手順4から繰り返す。

7. **トリアージ**
   - `runs/<ts>/findings.json` と `trace.jsonl` を読み、verified の finding を 1 つずつ判断する: 本物の脆弱性か、誤検知か。
   - 例: 存在しない route への 500 は IDOR ではない。ページ上の単語を拾っただけのものは脆弱性ではない。matcher が応答の根拠になっているかを trace で確かめる。
   - 番号付きの一覧にして、各項目に推奨 (export する / しない) と理由を付けてユーザーに見せる。
   - どれを export するかはユーザーに聞く。自分の判断だけで export しない。

8. **固定化** (ユーザーが選んだ後)
   - `npm run export -- --run <run> --finding <ids>`
   - `npm run validate`
   - `npm run regression`
   - 実際のコマンド出力を見て結果を報告する。実行していないものを成功と書かない。

9. **報告**
   - plan のパス、run ディレクトリ、`report.md` のパス、finding ごとの採用 / 不採用と理由、regression の結果。
   - 確認できたことと推測を分ける。
