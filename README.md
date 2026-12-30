# YORIAI（寄り合い）

人とAIエージェントがグループチャットで協働する、個人・招待制のローカルファーストアプリ。

**開発初期の検証版です。** 現在はMockのみ。実際のAIアカウント、APIキー、クラウド、外部通信は使用しません。

## すぐ試す

Node.js 24 LTS を用意し、リポジトリ直下で以下を実行します。

```sh
npm test
npm run demo
```

ブラウザで http://127.0.0.1:4317 を開くと、グループチャットのMockデモを試せます。メンバーを明示的に選択すると、対象のMock AIだけが返信します。未選択は人間のメッセージのみです。現時点はチェックボックスで対象を選ぶ試作で、入力欄の @候補・キーボード操作は今後の検証対象です。

このデモは単一利用者、ループバック、合成データ専用です。永続化・認証・実AI連携・DM・知人招待は未実装です。外部公開・トンネル接続は禁止です。サーバー停止で会話履歴は消えます。

## 履歴の残るHubを試す（Sprint 1a）

上の画面デモと独立したSQLite付きの**ローカルMock API**です。現時点ではGUIからこのDBには接続しません。Node.js 24 LTSで `npm run hub`、またはDocker Composeで `docker compose up --build`。ブラウザーで http://127.0.0.1:4318/healthz を開き、`"mode":"mock-local"` を確認してください。停止はCtrl+C（Dockerの後片付けは `docker compose down`）。再起動で履歴が残ります。外部公開・トンネル・実際のAI接続には対応しません。

[APIを使って部屋を作る・再開する・データを削除する](docs/local-hub.md)

## 設計と開発
- [プロダクト仕様](docs/specification.md)
- [アーキテクチャ](docs/architecture.md)
- [セキュリティ方針](docs/security.md)
- [スプリントと完了条件](docs/roadmap.md)
- [Hub配置の決定記録](docs/adr/0001-self-hosted-hub.md)
- [共同開発ルール](docs/collaboration.md)

公式AIランタイムを利用し、認証資格をアプリに取り込まない方針です。各AIの利用条件・アカウントの資格・料金は別途適用されます。YORIAIは推論を再販しません。

## ライセンス

MIT — [LICENSE](LICENSE)
