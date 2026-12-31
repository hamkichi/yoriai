# Google ACP v1：合成peerで確認した範囲

これはローカル試験用の通信部品です。Googleへの接続機能ではありません。[接続経路の調査と実機判断](provider-connections.md)のうち、標準入出力での限定的な往復だけを再現します。Hub、コンテナの起動手順、アプリの設定やUIには配線していません。最初の実機接続候補は引き続きCodexです。

Grok向けの合成変形も同じtransportを使います。[方式申告の差分と未確認事項](grok-acp-fixture.md)は別表にまとめています。

## 合成試験の実行

Node 24のリポジトリ直下で `node --test tests/acp-fixture.test.mjs`。新しいブラウザや外部CLIは必要ありません。通常の `npm test` にも含まれます。

[transport](../packages/acp-fixture/transport.mjs)にはプロセス起動・ネットワーク・資格情報取得の実装がありません。[試験](../tests/acp-fixture.test.mjs)だけがリポジトリ内の[固定Node peer](../tests/fixtures/acp-peer.mjs)を起動します。シェルなし、環境は空、標準エラーは破棄、Nodeのファイル読み取り許可はfixtureファイルのみ。peerは標準入出力と合成ID生成だけを行い、本文からコマンドを組み立てません。公開API・環境変数・任意コマンドで実プロバイダーに切り替える機能はありません。試験のパイプ供給関数と時計は信頼したテストコードであり、エンドユーザーの入力ではありません。

## ワイヤーと境界

- [GoogleのACP対応](https://antigravity.google/docs/ide/extensions/acp/)、[ACP v1の初期化](https://agentclientprotocol.com/protocol/v1/initialization)、[セッション開始](https://agentclientprotocol.com/protocol/v1/session-setup)、[プロンプトと停止](https://agentclientprotocol.com/protocol/v1/prompt-turn)、[stdio](https://agentclientprotocol.com/protocol/v1/transports)を参照（2026-12-31）。JSON-RPC 2.0のUTF-8 JSON行で、`initialize` v1 → `session/new`（架空の絶対作業パス、MCPなし）→ `session/prompt`（固定の合成テキスト1件）を実行。Codex固有の初期化通知やturn IDを流用しません。
- テスト内の合成状態・専用宛先・2種類の例文のみを受け付けます。会話、AI、世代、ジョブID、本文、合成状態の世代、発行時刻・10分の期限に一回券を束縛。起動前と本文を渡す直前に再照合します。実アカウント/料金/既存クレジットを判定するコードではありません。既定は何も起動せず、実経路は常に未接続です。
- 1ジョブ1パイプ・1新規セッション・1プロンプト。別会話や世代で前の履歴を再開せず、同じtransport内の既出セッションIDを拒否します。ジョブ予約は子の生成前に確定。失敗・切断後にも同一ジョブを再発行しません。上限はofferと使用済みIDを合わせ1,000件、同時16件。古い使用済みIDは追い出しません。実プロセスまたは再起動をまたぐ保証はありません。
- 応答は同じパイプ・セッションの `agent_message_chunk` のtextだけを有限長で結合。元のprompt IDに対する `end_turn` は完了、`refusal` は拒否です。`session/request_permission` には許可optionを返さず `cancelled` outcomeを返信。ファイル・端末を含む未対応の要求にはJSON-RPCエラーを返し、実行しません。
- `session/cancel` は通知で、送信だけでは取消になりません。元のpromptが `stopReason: cancelled` で終了した場合のみ取消。停止と競合して有効な通常終端が先なら完了です。不明な終端、期限切れ、切断、不正な行、終端後の追送などは未確定（unknown）、自動再送なし。専用パイプのEOFと子の正常終了を待ちます。これがこの試験のセッション終了に相当します。未交渉の永続セッション削除APIは呼びません。
- 受信1行16 KiB、合計64 KiB、本文4 KiB、相手からの要求32件、本体/停止期限最大30秒。生出力・標準エラー・入力内容はログに記録しません。本体/停止期限に達したらローカルの合成子を終了し、結果は未確定です。

**限定:** 書式は曖昧な重複キーを許さないコンパクトな合成JSON行に限定しています。実ACPが許す追加フィールド・異なるJSON表現・他のstop reason・認証・ツール・モデル選択・永続セッションなどは扱いません。Googleの実CLI互換、実認証、公式モデルの応答・停止、追加請求/既存クレジット非消費、実CLI内部のフック/ツール隔離は未検証です。実機での利用や料金確認を許可したことにはなりません。
