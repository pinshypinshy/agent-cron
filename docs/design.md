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
