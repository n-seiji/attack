# attack

ローカルの OWASP Juice Shop を対象に、Ollama が報告した候補を再検証し、人が選んだものを nuclei の回帰テストとして管理します。

**自分のローカル / 開発環境にだけ使ってください。** 他人の環境や本番に向けないでください。

`verify` が確認するのは、同じリクエストで判定条件が繰り返し成立するかどうかです。ページ内の単語だけで条件を満たす場合もあるため、`export` 前に人が脆弱性の有無を判断します。

## 安全モデル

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

必要なもの: Node 26.15.1 以上 (mise)、Docker (OrbStack など)、Ollama。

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

## 計画と記録

Claude Code と Codex は [security-probe](.claude/skills/security-probe/SKILL.md) を共有します。Codex 側の `.agents/skills/security-probe` は相対シンボリックリンクです。

[計画例](plans/juice-shop-example.md) の YAML front matter にある `requests` は、モデルの初回応答前に順番に実行されます。本文は既定の Juice Shop 向けヒントに代わります。

必須 request は LLM の自由探索と同じガード付きクライアントを通ります。許可リスト、`deniedPaths`、header 検査、予算は緩みません。必須件数が予算を超える場合、拒否 path を含む場合、正規化後に重複する場合は1件も送らず失敗します。429応答では `Retry-After` の秒数だけ次の必須 request を待ちます。header が無い場合は1秒、待機上限は60秒です。front matter がない計画は従来どおりガイダンスだけとして扱います。

対象の内部情報を含むため、`plans/` はサンプル以外を Git 管理から除外しています。計画のパス、SHA-256、本文、必須リクエストは `run_start` に残ります。

## 再現性

- 同じモデルと seed でも、応答に含まれる時刻やアプリの状態が変わると探索結果は変わります。生成中断時は `llm_error` で終了し、それまでの候補は再検証できます。
- ユーザー登録など、状態を変える操作は再送時に結果が変わることがあります。
- テンプレート ID はリクエストと判定条件のハッシュで決まり、タイトルや説明の変更では重複しません。
- fetch と nuclei は既定のヘッダが異なるため、`verify` と `regression` の結果が一致しない場合があります。
