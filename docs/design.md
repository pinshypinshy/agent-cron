# agent-cron 設計メモ

リポジトリをまたぐ取り決めは、Notionの「管理Webアプリ（ログイン補助・スクショ）設計メモ」の「インターフェースの取り決め（正本）」を正とする。このファイルには、agent-cronの中の設計判断と検証結果を書く。

## ほかのリポジトリへの編集の禁止（.claude/settings.local.json）

- 3つのリポジトリを並行して開発するあいだ、ほかの2つのリポジトリ（`~/dev/session-manager`、`~/dev/server-console`）への編集を `permissions.deny` の `Edit(...)` で禁止する
- 並行開発のときだけの設定で、ほかの人がこのリポジトリを使うときには要らない。そのため `.claude/settings.local.json` に書き、`.gitignore` でgitの管理から外す。リポジトリには入っていないので、並行開発をするときは各自で作る
- パスは `~/` で始める（ホームフォルダから見たパス）。`/` が1つだと、絶対パスではなく設定ファイルの場所から見たパスになる。絶対パスにするなら `//` で始める（公式ドキュメント permissions で確認）
- `Edit` のルールは Write・NotebookEdit にも効く。Bashは、Claude Codeが解析できるコマンド（リダイレクト、`sed`、`tee` など）にしか効かない。スクリプトの中からの書き込みは防げないので、うっかり防止にとどまる

## 検証1：claude -p を非対話で起動したときに Chrome連携が使えるか（2026-12-10）

結果：使えた。

- 環境：Claude Code 2.1.340。Remote Controlのプロセス（`claude remote-control --chrome --permission-mode auto`）とChromeとの中継プロセス（`claude --chrome-native-host`）が動いている状態で実行した
- コマンドの形

```sh
claude -p --chrome --output-format stream-json --verbose \
  --allowedTools "mcp__claude-in-chrome__list_connected_browsers,mcp__claude-in-chrome__select_browser,mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__tabs_create_mcp,mcp__claude-in-chrome__navigate,mcp__claude-in-chrome__get_page_text,mcp__claude-in-chrome__tabs_close_mcp,ToolSearch" \
  -- "<プロンプト>"
```

- `--allowedTools` は値を複数取るので、プロンプトの前に `--` が要る。`--` がないと、プロンプトがツール名として読まれてエラーで止まる
- 起動時の情報（stream-jsonの init）で、`claude-in-chrome` のMCPサーバーが `connected` になり、Chromeのツールが配られていた
- 接続中のブラウザは2つ。どちらも `isLocal: true` だったので、`isLocal` では実行しているマシンのChromeを見分けられない。deviceIdで指定する必要がある（実際のdeviceIdはリポジトリに書かない）
- プロンプトでdeviceIdを指定し、`select_browser` で選ばせた。ブラウザの選択を求められて止まることはなかった
- `tabs_context_mcp`（`createIfEmpty: true`）でこのセッション用のタブグループが作られ、example.comを開いてタイトル「Example Domain」を読み、タブを閉じた（グループも消えた）
- 9ターン、約24秒、`permission_denials` は空
- 同時に動くか：テストのあとも、Remote Controlと中継のプロセスは動き続けていた。別のセッション（このリポジトリの対話セッション）からも `list_connected_browsers` と `tabs_context_mcp` が普通に動いた

### 気づいたこと（未確認）

- テストのあと、別のセッションで `list_connected_browsers` を呼ぶと「Browser 2 is the one picked last and will be used」と返った。そのセッションでは、ブラウザを選んでいない。ブラウザの選択は、セッションごとではなく、セッションをまたいで共有されている可能性がある。そうであれば、予約したジョブがブラウザを選ぶと、ほかのセッションが使うブラウザも変わる。ドキュメントには「選択はほかのブラウザがつながっても保たれる」とあるだけで、セッションをまたぐかは書かれていない
- 公式ドキュメント（chrome）によると、Chrome連携には `/login` でのサインインが要る。APIキーや `claude setup-token` のトークンでは、`--chrome` を付けても無効になる。launchdから起動したときに同じサインインが使われるかは、まだ確かめていない
- 今回は対話シェルから起動した。launchd（LaunchAgent）から起動したときの環境（PATH、GUIセッション）でも動くかは、別に確かめる

## 検証2：ブラウザの選択はセッションをまたぐか（2026-12-10）

結果：選択はセッションごとに保たれるが、選んでいないセッションは「最後にどこかで選ばれたブラウザ」を使う。

- 手順
  1. セッションA（対話）で、ブラウザXを明示的に選ぶ
  2. セッションB（`claude -p`）で、ブラウザYを選ぶ
  3. セッションAで一覧を取ると、使うのはXのまま（メッセージは「is the one in use for this session」）
  4. 何も選んでいない新しい `claude -p` で一覧を取ると、使うのはY（メッセージは「is the one picked last and will be used」）
- 意味すること
  - 予約したジョブがブラウザを選ぶと、まだブラウザを選んでいないほかのセッションの既定も、そのブラウザに変わる
  - ジョブは、毎回最初に、実行するマシンのChromeを `select_browser` で明示的に選ぶ。別のブラウザは選ばない。こうすれば、既定は常に同じブラウザのまま変わらない
  - 「最後に選ばれた」がアカウント単位かマシン単位かは確かめていない

## 検証3：LaunchAgentから claude -p --chrome を起動できるか（2026-12-10）

結果：できた。

- 一時的なLaunchAgent（ラベルは `com.<ユーザー名>.agent-cron.test-chrome`）を作り、`launchctl bootstrap` と `kickstart` で起動した。終わったあと、`bootout` してplistを消した
- plistでは、`PATH`（`~/.local/bin` を含む）、`WorkingDirectory`、標準出力・標準エラーの出し先だけを指定した。標準入力は指定しなくても待たされなかった（対話シェルからの起動では、stdinをつながないと3秒待つという警告が出たので、`< /dev/null` を付けた）
- 起動時の情報で `claude-in-chrome` が `connected`。サインインはlaunchdからでも使えた
- 1回目は、`--allowedTools` に入れていなかった `read_page` をモデルが選び、拒否された。ツールの結果は「Claude in Chrome requires permission.」で、モデルはこれを拡張機能のサイトの許可の問題だと誤って説明した。実際の原因は、結果の `permission_denials` に記録されていた
- 2回目は、`read_page` を足して成功した（7ターン、約18秒、終了コード0）

### 設計に反映すること

- 許可していないツールが拒否されたことは、モデルの説明ではなく、結果の `permission_denials` で判定する
- Chromeを使う作業では、読み取り系のツール（`read_page`、`get_page_text`、`find` など）を一通り許可する。足りないと、作業がうまくいかなかった理由をモデルが取り違える
- `is_error=false`・終了コード0でも、作業が成功したとは限らない（1回目も両方とも成功を示していた）。作業の結果は、モデルに構造化して返させて判定する

## 検証4：予約の登録から通知までの通しのテスト（2026-12-10）

結果：通った。

- `~/.config/agent-cron/config.json` に実行するマシンのChromeのdeviceIdを書き、3分後の一回きりの予約（example.comを開いてタイトルを読む）を置いた
- `validate` と `sync` で LaunchAgent が登録された。plist の時刻（月・日・時・分）、`ProgramArguments`、`PATH` が想定どおりだった
- 予約時刻ちょうどに launchd が `run` を起動し、約21秒で終わった。`run.json` は `succeeded`、`structured_output` に結果があり、`permission_denials` は空だった
- 一回きりの予約の処理済みの記録が書かれた
- 通知は inbox/ に置かれ、動いていた server-console がすぐに読んで処理済みにした（形の検証で弾かれなかった）
- 予約のファイルを消して `sync` すると、LaunchAgent が外れた

## 検証5：ほかのセッションから予約を登録する（2026-12-10）

結果：通った。ただし、スキルが届く前は手順で迷った。

- 新しいセッションに「5分後に example.com のタイトルを読む作業を予約して」と頼んだ
- クラウドの環境で始まったセッションは、スキルを読んで、ここでは agent-cron を使えないと判断して止まった
- 実行するマシンのセッションには、まだスキルが届いていなかった。そのため、セッションの中だけで動く予約（CronCreate）を使おうとした。agent-cron を使うよう指示すると、`--help` に JSON の書式がなかったので、ソース（スキーマとアダプタ）を読んで予約を作った。そこで、書式と例を `--help` に載せた
- `add` で登録され、予約時刻ちょうどに実行されて `succeeded`、通知も server-console に受け取られた
- `list` の「登録=あり」を、相手のセッションは「launchd に登録済み」と読んだ。実際は plist のファイルがあるかしか見ていなかったので、`launchctl print` で確かめる「launchd=登録済み／未登録」に直した
- 一回きりの予約は、実行したあとも、次の `sync` か `remove` までは LaunchAgent が残る（実行中のジョブが自分を `bootout` すると、自分のプロセスも止まるため）。残っていても、処理済みなので再び動くことはない

## 設計

### 技術

- Node.js v26、TypeScript（`tsc` でビルド）、ESM、npm。テストは Node 標準の `node:test`
- 依存パッケージ：`zod`（実行時。設定ファイルと通知の形を検証する。3つのリポジトリで同じものを使う取り決め）、`typescript`・`@types/node`（開発時だけ）。版は固定（`--save-exact`）し、lockファイルをコミットする

### 置き場所

| もの | 場所 |
| --- | --- |
| 予約のファイル（1件1ファイル） | `~/.config/agent-cron/jobs/<id>.json` |
| マシンごとの設定 | `~/.config/agent-cron/config.json` |
| 一回きりの予約を処理したかの記録 | `~/Library/Application Support/agent-cron/jobs/<id>.json` |
| ロック、一時ファイル | `~/Library/Application Support/agent-cron/run.lock`、`tmp/` |
| 実行ログ | `~/Library/Logs/agent-cron/runs/<id>/<開始時刻>/`（`run.json`、`stdout.txt`、`stderr.txt`） |
| launchd の標準出力・標準エラー | `~/Library/Logs/agent-cron/launchd/<id>.out.log`・`.err.log` |
| 生成する LaunchAgent | `~/Library/LaunchAgents/com.<ユーザー名>.agent-cron.job.<id>.plist` |

- ラベルの接頭辞のユーザー名は、コードに書かず実行時に読む
- サンプル（架空の値）は `samples/` に置く。通知のサンプルは、読む側（server-console）がテストに写して使う

### 予約のファイルの形式

- 1件1ファイルにする。Claude が予約を足すときに、ほかの予約のファイルを書き換えずに済み、壊したときの影響が1件にとどまる
- JSON にする。TOML は読むのに依存パッケージが要り、Claude がそのまま書けるのは JSON も同じため
- 項目：`schemaVersion`（1）、`id`（英小文字・数字・ハイフン。ファイル名と一致させる）、`agent`、`description`（任意）、`prompt`、`schedule`、`enabled`（既定 true）、`timeoutMinutes`（既定 30）、`maxDelayMinutes`（既定 10）、`options`（エージェントごと）
- `schedule` は次のどちらか
  - 一回きり：`{"once": "<時差付きの ISO 8601。秒は 0>"}`
  - 繰り返し：`{"calendar": [{"month"?, "day"?, "weekday"?, "hour"?, "minute"}]}`。launchd の `StartCalendarInterval` に変換する
- 繰り返しの `minute` は必須。省くと launchd では毎分の実行になるため
- `day` と `weekday` の同時指定は禁止。crontab(5) では「どちらかに合えば実行」で、launchd.plist(5) は「crontab と似ている」としか書いていないので、解釈が分かれる指定を作らせない
- 知らないキーはエラーにする（書き間違いを黙って無視しないため）

### コマンド

- `agent-cron add [--replace]`：標準入力の予約の JSON を検証してから `jobs/<id>.json` に書き、`sync` する。形が正しくない、同じ id がある（`--replace` なし）、一回きりで時刻を過ぎている、実行に必要な設定が足りない、のどれかなら書かない。ほかのセッションの Claude は、予約のファイルを直接書かずにこれを使う（壊れた予約のファイルが置かれると、`sync` が全体を止めるため）。書くのは渡された形のままで、既定値では埋めない
- `agent-cron remove <id>`：予約のファイルを消し、`sync` する
- `agent-cron sync`：予約のファイルから LaunchAgent を作り直す。読めない予約のファイルが1つでもあれば、何も変えずにエラーにする（壊れた設定で既存の予約を消さないため）。触るのは、自分の接頭辞で始まるラベルだけ
- `agent-cron run <id>`：launchd が予約時刻に呼ぶ。`--now` を付けると、時刻を確かめずに今すぐ実行する（一回きりの予約も処理済みにしない）
- `agent-cron list`、`agent-cron validate`
- Claude は `add` で予約を登録する

### 実行の流れ（run）

1. 設定と予約のファイルを読む。読めなければ `job_failed` を通知する（予約が動かないまま気づけない事態を防ぐ）
2. 予約時刻かを確かめる
   - launchd は、スリープ中に過ぎた予約を、起きたときに実行する（launchd.plist(5)）。予約時刻から `maxDelayMinutes` より遅れていたら実行せず、`job_failed` を通知する
   - 一回きりの予約は、launchd では年を指定できない。翌年の同じ日付に起動されたときは、時刻ではないとして何もしない
   - 一回きりの予約は、処理したら記録し、次の `sync` で LaunchAgent を外す
3. エージェントの実行に必要な設定がそろっているかを、アダプタに確かめさせる
4. ロックを取る。Chrome が1つなので、予約は1件ずつ実行する。予約時刻＋`maxDelayMinutes` までに取れなければ、`job_failed` を通知する
5. 一回きりの予約は、実行の前に処理済みにする。途中で落ちて再び起動されても、確定操作を2回しないため
6. エージェントを起動し、出力を実行ログに書く。`timeoutMinutes` を過ぎたら、プロセスグループごと SIGTERM、10秒後に SIGKILL を送る（エージェントが MCP サーバーなどの子プロセスを起動するため）
7. 結果を `run.json` に書き、server-console に通知する

- plist では `ProcessType` を `Interactive` にする。指定しないと CPU と I/O が軽く絞られる（launchd.plist(5)）ので、時刻に間に合わせたい作業では絞らせない
- `PATH` は plist で渡す（launchd のジョブは `~/.zshenv` を読まない）。既定は `~/.local/bin` と `/usr/local/bin` などで、`config.json` の `path` で変えられる

### アダプタ

- `AgentAdapter` インターフェース（`src/adapters/types.ts`）：`optionsSchema`（予約の `options` の検証）、`checkReady`、`buildInvocation`（起動するコマンド）、`interpretResult`（出力から結果を判定）
- 予約できるエージェントの名前は `src/adapters/names.ts` の `AGENT_NAMES` にだけ書く。`src/adapters/index.ts` の対応表は、名前をすべて網羅しないとビルドが失敗する（名前を1つ足してビルドが失敗することを確かめた）。予約のファイルの `agent` も同じ名前の一覧で検証する
- 結果は4種類：`succeeded`、`failed`、`stopped_logged_out`、`stopped_unexpected`。それぞれ通知の `job_succeeded`、`job_failed`、`job_stopped_logged_out`、`job_stopped_unexpected` になる

### Claude のアダプタ

- コマンド：`claude -p --output-format json --permission-prompts none --json-schema <結果の形> --append-system-prompt <固定のルール> --allowedTools <ツール> --chrome|--no-chrome [--model] [--max-turns] -- <プロンプト>`
- `--permission-prompts none`：確認が要る操作を、誰にも聞かずに拒否させる（`claude --help`）。公式ドキュメント（headless）には、既定の `host` では「ホストの答えを待つ」ともあるので、明示する
- 権限モードは指定しない。許可したツール以外で確認が要るものは拒否される
- 許可するツール：`ToolSearch` と、Chrome を使う予約では Chrome のツールのうち、読み取りとページの操作に要るもの（`src/adapters/claude.ts` の `CHROME_TOOLS`）。読み取り系を一通り入れるのは、検証3で、足りないとモデルが失敗の原因を取り違えたため。`javascript_tool`、`file_upload`、`upload_image`、通信やコンソールの読み取り、`gif_creator` は入れない。要る予約だけ `options.allowedTools` で足す
- 固定のルール（システムプロンプトに追加）：無人の実行であること、ログイン・パスワード・ワンタイムコードの入力をしないこと、ログイン画面が出たら `stopped_logged_out`、想定と違えば `stopped_unexpected`、指示にない確定操作をしないこと、CAPTCHA を突破しないこと。Chrome を使う予約では、最初に `config.json` の `claude.chromeDeviceId` のブラウザを選び、自分用のタブだけを使って最後に閉じること
- 判定：結果は `--json-schema` の `structured_output`（公式ドキュメント headless で確認、実際の出力でも確認）から取る。`structured_output` がない・`is_error` が true・出力が読めない・時間切れは `failed`。終了コードは使わない（検証3で、失敗しても 0 だった）。`permission_denials` に載ったツールは、まとめに書き添える
- `options`：`chrome`（既定 true）、`allowedTools`、`model`、`maxTurns`
