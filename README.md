# attack

ローカルの LLM (Ollama) が、自分で立てた脆弱な Web アプリ (OWASP Juice Shop) を HTTP で探索し、脆弱性の候補を報告する防御的セキュリティテストツールです。候補は決定的に再検証し、人が選んだものだけを nuclei テンプレートにして git で管理します。以後の回帰テストは LLM なしの nuclei が行うので、固定の入力に対して毎回同じ結果になります。

**自分のローカル / 開発環境にだけ使ってください。** 他人の環境や本番に向けないでください。

## 3 段階の流れ

```
(1) probe   LLM が探索して候補を報告         非決定的  -> runs/<ts>/trace.jsonl
(2) verify  trace の request を再送して確認     決定的    -> runs/<ts>/findings.json
    人が findings.json を読み、採用する finding を選ぶ
(3) export  選んだ finding を nuclei 化         決定的    -> findings/<id>.yaml (git 管理)
    regression  nuclei が findings/ を実行して合否判定
```

verify が確認するのは「同じリクエストで matcher が毎回成り立つか」だけです。LLM の報告が脆弱性として意味を持つかどうかは判断しません。たとえば 8B モデルは、ページに出てきた単語 (チャレンジ名など) を「脆弱性」として報告することがあり、これは verify を通ります。そのため export は `--finding <id,...>` で人が選んだものだけを対象にします。

## 安全モデル

コードで強制しています (プロンプトのお願いではありません)。

- **許可リスト**: `targets.json` の `allowedOrigins` (既定は `http://localhost:3000` と `http://127.0.0.1:3000` だけ)。スキーム・ホスト・ポートが完全一致しないものは拒否します。
- **ガード付き HTTP クライアント** (`src/http/client.ts`) だけがリクエストを送ります。エージェントが渡せるのは path (と method / headers / body) だけです。path は target の origin に対して解決し、解決後の origin を再検査するので、`//evil.com/x`、絶対 URL、`\\evil.com` では抜け出せません。URL として解釈できないものも拒否します。`Host` などのヘッダは指定できません。
- **正規化した request を記録・再送・出力します。** クライアントが解決した `pathname + search` が trace、verify、findings.json、nuclei テンプレート、id のすべてで同じになります。body を送るときは Content-Type が必須です (fetch の暗黙の `text/plain` と nuclei の差を防ぐため)。
- **deniedPaths**: `targets.json` の `deniedPaths` (既定は `/api/Challenges`) を probe のクライアントが拒否します。LLM が採点用の課題一覧を読んで「脆弱性」にしてしまうのを防ぐためで、デコード後にスラッシュ、バックスラッシュ、`.`、`..` を正規化し、大文字小文字を区別せず前方一致で判定します。`eval` だけは自分でこの一覧を読む必要があるので、拒否リストなしのクライアントを使います。
- **リダイレクトは追従しません** (`redirect: "manual"`)。`Location` はデータとして LLM に返します。
- **予算**: リクエスト数、全体のタイムアウト、リクエスト毎のタイムアウト、読み込む応答の最大バイト数。LLM に見せる body は 4KB に切り詰めます。
- **計画付きprobeの探索配分**: 完全に同じ request は再送しません。通常の GET / HEAD による巡回は request 予算の半分、最大8件までにし、残りを query、header、body、method、異常 path を変えた検査に残します。入力を変えた request を最低4件 (残り予算が4件未満なら残り全部) 送るまで `finish` を拒否します。
- **LLM の tool 引数は検証してから使います。** 不正なら理由をモデルに返し、trace にも残します。
- すべての手順 (LLM のメッセージ、tool 呼び出し、リクエスト、応答、拒否) を `runs/<ts>/trace.jsonl` に記録します。`runs/` は gitignore 済みです。
- export もガードを通ります。guard が拒否する path / ヘッダ、`{{` を含む request / matcher (nuclei の変数展開と衝突する) は export できません。
- Juice Shop は `127.0.0.1:3000` にだけ bind します (LAN からは見えません)。nuclei (regression) は `internal: true` のネットワークだけに接続し、外部へ出られません。docker image は版を固定しています (`bkimminich/juice-shop:v20.5.0`、`projectdiscovery/nuclei:v3.11.1`)。

## セットアップ

必要なもの: Node 26 (mise)、Docker (OrbStack など)、Ollama。

```sh
npm install
ollama pull qwen3:14b     # Ollama サーバが 127.0.0.1:11434 で動いていること
npm run env:up            # Juice Shop を作り直して起動 (healthy になるまで待つ)
```

TypeScript は Node の type stripping でそのまま実行します (フラグ不要、ビルドなし)。そのため enum や namespace などは使えません (`erasableSyntaxOnly`)。nuclei はホストに入れず、docker image で動かします。

## コマンド

| コマンド | 内容 |
| --- | --- |
| `npm run env:up` | Juice Shop を新しい状態で起動 (毎回 `--force-recreate`) |
| `npm run env:down` | 停止して削除 |
| `npm run probe` | LLM が探索 (オプションは下記) |
| `npm run verify [-- --run runs/<ts>]` | 候補を再送して verified / rejected を判定 (`--replays N`、既定 2)。`--run` 省略時は最新の run。target に接続できないときは致命的エラーで終了し、findings.json は書き換えません |
| `npm run export -- --run runs/<ts> --finding f1,f3` | 選んだ verified の finding を `findings/<id>.yaml` に出力。`--finding` は必須 |
| `npm run validate` | `findings/` を `nuclei -validate` (docker) で検証 |
| `npm run regression` | Juice Shop を作り直し、`findings/` を nuclei (docker) で実行して合否を判定。全 template の id が結果に出れば OK、出ない id があれば表示して終了コード 1 |
| `npm run eval` | Juice Shop の solved チャレンジ数と一覧を表示してスナップショットを保存。probe の後に `npm run eval -- --before <スナップショット>` で前後を比較 |
| `npm test` / `npm run typecheck` | `node --test` / `tsc --noEmit` |

`probe` のオプション: `--model` (qwen3:14b)、`--target`、`--max-requests` (50)、`--run-timeout-sec` (600)、`--seed` (42)、`--plan` (Markdown の計画、8192 バイトまで)。それ以外 (temperature 0.7、num_ctx 16384、リクエストのタイムアウト、最大応答バイト数、最大ターン数など) は `src/constants.ts` の固定値で、すべて trace の `run_start` に記録します。

例: `npm run probe -- --max-requests 30`

## エージェントによる計画

Claude Code または Codex が対象のソースや API を読んで計画 (`plans/<日付>-<対象>.md`) を書き、`npm run probe -- --plan <計画>` で探索の指針として渡せます。計画 → probe → verify → トリアージ → export → regression の手順は、共通の `security-probe` skill にあります。実体は `.claude/skills/security-probe/` に置き、Codex 用の `.agents/skills/security-probe` から相対シンボリックリンクで参照しています。例は `plans/juice-shop-example.md`。

計画の先頭に YAML front matter の `requests` を置くと、LLM の最初の応答より前に全件を順番どおり実行します。

```yaml
---
requests:
  - method: GET
    path: /search?q=baseline
  - method: GET
    path: /search?q=baseline%27
  - method: HEAD
    path: /company
    headers:
      Accept: text/html
---
```

必須 request は LLM の自由探索と同じガード付きクライアントを通ります。許可リスト、`deniedPaths`、header 検査、予算は緩みません。必須件数が予算を超える場合、拒否 path を含む場合、正規化後に重複する場合は1件も送らず失敗します。429応答では `Retry-After` の秒数だけ次の必須 request を待ちます。header が無い場合は1秒、待機上限は60秒です。front matter がない計画は従来どおりガイダンスだけとして扱います。

計画の path、ファイルの sha256 (`shasum -a 256` と一致)、本文、必須 request は trace の `run_start` に記録します。計画を渡すと、Juice Shop 向けの開始時のヒント (`/ftp` など) は使わず計画だけを渡すので、Juice Shop 以外のアプリにも使えます。`plans/` は例以外 git 管理外です (計画に対象アプリの内部構造が入るため。本文は trace に残ります)。

## 再現性

決定的な部分:

- verify / export / regression。同じ trace と同じ Juice Shop の状態なら同じ結果になります。
- template の `id` は request と matcher のハッシュ (`probe-<12 桁>`) です。title や rationale は含めないので、同じ内容を再 export しても重複しません。

非決定的な部分:

- probe。同じモデル (digest を trace に記録) と seed なら、モデルへの入力が同じである限り同じ探索になります (確認済み)。ただし Juice Shop は起動のたびに DB の `createdAt` などに現在時刻を入れるので、それを含む応答を見た時点から入力が変わり、探索が分かれます。探索の再現性は保証せず、再現性は (2)(3) と regression で担保します。
  - 入力を揃えるために、応答の `date` ヘッダはモデルに見せず (trace には残す)、モデルが返したツール引数はキー順を揃えてから履歴に戻します。
  - temperature 0 だと qwen3 が同じリクエストを繰り返したり、Ollama が `token repeat limit` で生成を中断したりしたため 0.7 にしています。生成の中断は `llm_error` として run を終え、それまでの finding は verify に回せます。
- 対象アプリの状態。Juice Shop は操作 (ユーザ登録など) で状態が変わります。`env:up` で毎回作り直すのは、そのためです。登録のような非冪等な request は、2 回目の再送で結果が変わり rejected になることがあります。
- nuclei は fetch と違うデフォルトヘッダ (User-Agent など) で送ります。応答がそれに依存する finding では、verify で通っても regression で一致しないことがあります。

## ファイル構成

```
src/http/        ガード付きクライアント、許可リスト、path / ヘッダの検査
plans/           probe に渡す計画 (Markdown)
.claude/skills/  Claude Code / Codex 共通の skill (security-probe)
.agents/skills/  Codex 用の skill 参照 (相対シンボリックリンク)
src/probe/       エージェントループ、tool 定義と引数検証、trace、Ollama 接続
src/verify/      trace の読み込み、再送、findings.json
src/export/      nuclei テンプレート生成
src/eval/        Juice Shop のチャレンジ状況
src/regression/  regression の合否判定
targets.json     許可する origin と、probe が拒否する path
findings/        export 済みの nuclei テンプレート (git 管理)
compose.yaml     juice-shop と regression (profile: regression)
```

`.gitignore`: `node_modules/`、`runs/` (trace と findings.json)、`regression-results/*` (`.gitkeep` を除く)、`.env`。
