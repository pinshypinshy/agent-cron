# agent-cron

エージェント（最初は Claude Code の `claude -p`）の作業を、時刻を指定して launchd で実行する macOS 用のツール。

- 予約は `agent-cron add < job.json` で足す（`~/.config/agent-cron/jobs/<id>.json` に1件1ファイルで置かれ、LaunchAgent が作られる）
- 結果は `~/Library/Logs/agent-cron/runs/` に残し、通知を `~/Library/Application Support/server-console/inbox/` に置く
- 設計と検証の記録は [docs/design.md](docs/design.md)。設定と予約の例は [samples/config/](samples/config/)

## 使い方

```sh
npm ci
npm run build
node dist/cli.js add < job.json      # 予約を足す（--replace で置き換え）
node dist/cli.js remove <id>
node dist/cli.js validate
node dist/cli.js sync
node dist/cli.js list
node dist/cli.js run <id> --now   # 予約を今すぐ試す
```

## テスト

```sh
npm test
```
