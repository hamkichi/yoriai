# アーキテクチャ v0.1（提案）

```mermaid
flowchart LR
  UI["Web/PWA・Desktop"] -->|HTTPS/WSS| HUB["Hub: 会話・認可・キュー"]
  HUB --> DB["SQLite"]
  HUB <-->|端末認証/WSS| C["ローカル Connector"]
  C --> T3["既存 T3 Code セッション"]
  C --> ACP["公式 ACP/CLI/App-server"]
  HUB <-->|端末認証/WSS| F["招待者の端末 Connector"]
  F --> A["招待者の公式AI"]
```

HubはAIを持たない。ローカル認証済みランタイムをConnectorが操作し、Hubは会話、アクセス権限、ルーティング、キューを管理する。実装の本線はTypeScript・Node.js・Fastify・SQLite・WebSocket、WebはReact/Vite/PWAを候補にする。現時点の依存ゼロのMockは機能を独立検証するための試作であり、この技術選定を確定するものではない。

## データモデル予定
users / devices / rooms / room_members / agents / agent_sessions /
conversations / conversation_members / messages / runs / jobs / approvals / audit_events

- メッセージは順序番号・発信者・対象・引用・run IDを持つ。
- ジョブは保存と同じトランザクションで生成、(source_message_id, target_agent_id, action_id) を一意にする。
- キュー状態: queued / leased / running / awaiting_owner / waiting_device / blocked_quota / completed / failed / cancelled / unknown。
- 接続断で外部処理の結果が不明ならunknown。勝手にリトライしない。
- WSSはイベント差分、再接続時はseqによる再同期。認可は常にサーバー側。
- DMに必要なメンバーとAI所有者以外を入れない。管理者によるサーバーDBアクセスまで隠せるE2EEとは異なる。

## 実行制限（初期候補）
1体あたり1実行、全体3並列、run当たり8回まで、委任深さ2。AI本文の @ は単なるテキスト。明示された構造化ハンドオフのみルーティングする。利用者が認可した対象・範囲・条件をサーバーで照合する。他者所有のAIは承認待ちとし、利用枠は共有しない。

## Adapter
- probe: 導入・認証・利用可能機能を検査
- login: 提供元公式認証を開く
- start / send / cancel: セッション作成・ストリーミング・停止
- event: message delta/final, approval, status, error
- ACP: initialize, authenticate, session/new, session/prompt, session/update, session/cancel。機能検出後に有効化する。[ACP仕様](https://agentclientprotocol.com/protocol/v1/overview)
- T3: 登録済みスレッドの公式CLI/MCP。ユーザー本文は標準入力、シェル展開なし。ローカルのAI資格をアプリにコピーしない。実バージョンで確認する。

## API案
POST /api/rooms, POST /api/rooms/:id/invites, POST /api/invites/redeem,
POST /api/conversations/:id/messages, GET /api/conversations/:id/messages,
GET /api/agents, POST /api/agents/pair, POST /api/jobs/:id/cancel,
POST /api/approvals/:id/decision, WSS /api/events, WSS /connector。

初期MockのAPIは別に /demo/* とし、本番APIと誤認できないようにする。
