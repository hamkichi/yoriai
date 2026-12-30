# Codex アダプタ（Sprint 1c）

Hubは `createCodexAdapter({mode:"mock"})` に固定する。実アカウント・CLI・外部通信なし。実経路は常に未接続で `billingSafety=unknown`。認証種別、実効provider/endpoint、上書きなし、追加費用なし、アカウント状態の世代を合成データで模擬する。Mock専用接続先だけを許可し、残量は参照しない。実機の安全性を判定する機能は未実装。

発言ごとに部屋・AI・世代に一意な新規threadとturnを割り当て、resume/forkしない。承認は本文・部屋・AI・世代・thread・turn・依頼ID・アカウント世代・期限をハッシュで束縛し、Hubが一度だけ消費する。開始直前にも再照合する。Mockの通知は専用turnの終端をまとめた配列で渡す。同一thread/turnの終端1件のみを採用し、割り込みの受付では確定しない。実際のapp-server通信やストリームのテストではない。

## PR #8 のexecスパイク（テスト専用）

旧スパイクのJSONL解析とプロセス制御は注入したテストダブルでのみ検証する。既定のプロセス起動機能は無効。Hubからこの経路を選択できない。

## 成功条件と停止

`send()` は `codex exec --json --ephemeral -s read-only -` の起動を模擬し、本文を標準入力だけに渡す。標準出力の上限は合計 8 MiB。正常終了し、[JSONL イベント](https://developers.openai.com/codex/noninteractive/) に失敗や不正な終端がなく、最後に `turn.completed` がちょうど1件ある場合だけ、`item.completed` に含まれる最後の `agent_message` の本文を返す。本文がないか空白だけなら `NO_MESSAGE` となる。

送信エラーは `CodexAdapterError.code` で区別する。終端欠落は `INCOMPLETE_TURN`、重複、終端後の追加イベント、未知の `turn.*` は `UNKNOWN_TURN`、終端前の `turn.failed` や `error` は `TURN_FAILED`。ほかに `EXIT`（終了コードは `exitCode`）、`INVALID_JSONL`、`TIMEOUT`、`CANCELLED` などがある。自動再試行はしない。

両操作の `timeoutMs` は既定で 120 秒（120000 ミリ秒）。タイムアウト時や送信中のキャンセル時には直接起動したローカルプロセスに SIGKILL を送る。子孫プロセスの停止は保証しない。**ローカルの kill と遠隔ターンの停止は別の操作である。** 遠隔ターンの停止や完了を確認できない限り、結果は `unknown` として扱い、同一セッションで再送しない。

## 制約と安全性

セッション継続とストリーミングは未対応。app-server 移行時は呼び出し側の `probe` と `send` を入口に残し、CLI 起動と JSONL 解析を接続初期化、スレッド管理、ターン開始・通知処理・中断に置き換える。

`command`（既定は `codex`）と `cwd` は信頼できるローカル設定で固定する。読み取り専用でもファイルの参照は可能なため、秘密を含まない専用リポジトリを使う。認証は公式 CLI に任せ、資格情報を保存しない。標準エラーは破棄し、本文や生イベントをログに残さない。応答は信頼できないテキストとして扱う。
