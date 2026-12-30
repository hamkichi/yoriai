# アーキテクチャ v0.1（提案）

```mermaid
flowchart LR
  UI["Web/PWA・Desktop"] -->|HTTPS/WSS| HUB["Hub: 会話・認可・キュー"]
  HUB --> DB["SQLite"]
  HUB <-->|端末認証/WSS| C["ローカル Connector"]
  C --> T3["T3 任意アダプター"]
  C --> B["公式個人AIブリッジ（未検証）"]
  C --> ACP["公式 ACP/CLI/App-server"]
  HUB <-->|端末認証/WSS| F["招待者の端末 Connector"]
  F --> A["招待者の公式AI"]
```

HubはAIを持たない。ローカル認証済みランタイムをConnectorが操作し、Hubは会話、アクセス権限、ルーティング、キューを管理する。Sprint 1aでは専用のNode.js 24 LTS、組み込みHTTP・SQLiteを使い、サーバーの外部依存とセットアップ手順を増やさない。型とHTTP契約は [ローカルHub API](local-hub.md) に固定する。WebはReact/Vite/PWA、Radix Primitives・CSS Modules・Lucideを採用し、[生成りと藍](design.md)に従う（実装はSprint 1b）。WebSocketや実Connectorはこのスライスに含めない。

## 配置
設計上はコンテナに配置できる形を維持し、Sprint 1dの試用経路はネイティブNodeとする。Dockerはdigestを固定した構成案であり、実Compose起動は未検証。SQLiteは専用volumeに保持する。将来の利用者自身のPC/VMへの配置を想定し、公式ホスティングを提供しない。初期はloopbackのみ。遠隔アクセスは将来、所有者が非公開HTTPS/VPNを選び認証・認可検証を終えてから。外部のAI端末も各所有者のConnectorがHubへアウトバウンド接続し、資格情報をHubに移さない。Hubや端末が停止している間は実行不可。[ADR 0001](adr/0001-self-hosted-hub.md)

## データモデル予定
users / devices / rooms / room_members / agents / agent_sessions /
conversations / conversation_members / messages / runs / jobs / approvals / audit_events

- メッセージは順序番号・発信者・対象・引用・run IDを持つ。
- ジョブは保存と同じトランザクションで生成、(source_message_id, target_agent_id, action_id) を一意にする。
- キュー状態: queued / leased / running / awaiting_owner / waiting_device / blocked_quota / completed / failed / cancelled / unknown。
- 接続断で外部処理の結果が不明ならunknown。勝手にリトライしない。
- WSSはイベント差分、再接続時はseqによる再同期。認可は常にサーバー側。
- `agent_sessions` の結合キーは (conversation_id, agent_id, generation)。同一provider/session refの別conversationへの割当をストレージで拒否。会話履歴の利用権限の変化（招待・退出・失効等）で世代を切り替え、旧ランタイムを停止し、旧セッションを別会話に再利用しない。提供元が会話境界を保証できない状態なら接続を止める。
- 文脈は許可済みの参加後履歴から直近20件/12,000文字まで（両方の上限適用、提供元の制限に合わせて縮小）。既存セッションが保持済みの発言は再注入しない。要約・ファイルは同じACL境界、参加前履歴は既定非共有。時間範囲・権限をすべての再取得で確認。
- DMに必要なメンバーと両AI所有者以外を入れない。管理者によるサーバーDBアクセスまで隠せるE2EEとは異なる。

## 実行制限（初期候補）
1体あたり1実行、全体3並列、run当たり8回まで。ルートの人間依頼から発生した初回AIジョブをdepth=0、AI→AIの1回目をdepth=1、2回目をdepth=2とし、depth>=3を拒否（現Mockと一致）。AI本文の @ は単なるテキスト。明示された構造化ハンドオフのみルーティングする。利用者が認可した対象・範囲・条件をサーバーで照合する。他者所有のAIは承認待ちとし、利用枠は共有しない。
- `delegatedTargets`、残予算、visited、sender/requesterは認証済み主体及び保存済みrun・所有者が設定した許可済みルールからサーバーが導出。AIやクライアントの自己申告を信用しない。予算予約と重複拒否は原子的に行う。
- 現Mockの汎用handoffは経路内での同じAI再訪を禁止する。レビューのA→B→Aは将来の明示的なworkflowで扱う。固定した作成・査読・修正ステージIDと、同じrunの共有予算・ステージ重複拒否・有限回数を用いる。AI本文から勝手に再訪しない。親ステージ未完なら待機。詳細の受入テストはSprint 2。
- 他者所有AIの承認は具体的な1ジョブ/内容hash/送信先/期限に束縛する。承認の横流しや別ジョブ再利用を禁止。承認箱を対象AIの所有者だけに提示、標準10分で失効、拒否・期限切れ・取消・参加解除はcancelled。承認後も実行直前にACL・期限・所有者・payload・予算を再検査し、同じ承認は二度消費しない。部屋単位の恒久許可は初期仕様外。
- `blocked_quota` は公式ランタイムの明確な制限イベントを確認した時のみ。判断不能、料金条件不明、外部実行結果不明は `unknown` として停止。端末停止/スリープ時に未開始のjobは `waiting_device`、10分の開始期限内のみ待機し、期限後はcancelled。実行中切断の自動再送は不可。

## Adapter
- probe: 導入・認証・利用可能機能を検査
- login: 提供元公式認証を開く
- start / send / cancel: セッション作成・ストリーミング・停止
- event: message delta/final, approval, status, error
- ACP: initialize, authenticate, session/new, session/prompt, session/update, session/cancel。機能検出後に有効化する。[ACP仕様](https://agentclientprotocol.com/protocol/v1/overview)
- T3（任意）: 当該conversation専用の登録済みスレッドの公式CLI/MCP。ユーザー本文は標準入力、シェル展開なし。ローカルのAI資格をアプリにコピーしない。実バージョンで確認する。T3を必須とはしない。Sprint 1はCodex app-server（codex execスパイク可）を優先し、他プロバイダーへの展開時は公式ACP直接経路を共通候補とする。
- 個人AI（任意）: 登録した公式MCP/対応する正式なブリッジを利用。起床、受信、返信、文脈分離、同意の実機能力を証明できなければ手動共有まで。
- ConnectorはmacOS・Windows（必要に応じWSL）・Linux向けを段階的に提供。公式ランタイム導入とログインは利用者の操作。配布物の署名・ハッシュ、更新前確認、固定バージョンと互換性検証。自動更新で実行や権限変更は行わない。

## API案
POST /api/rooms, POST /api/rooms/:id/invites, POST /api/invites/redeem,
POST /api/conversations/:id/messages, GET /api/conversations/:id/messages,
GET /api/agents, POST /api/agents/pair, POST /api/jobs/:id/cancel,
POST /api/approvals/:id/decision, WSS /api/events, WSS /connector。

初期MockのAPIは別に /demo/* とし、本番APIと誤認できないようにする。
