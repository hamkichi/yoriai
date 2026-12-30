# Codex アダプタ（Sprint 1 スパイク）

ローカルの Connector から、本人が公式 CLI でログイン済みの Codex を単発で呼び出す。Node.js 24 以上で動作し、追加依存はない。

## 送信前の確認

`send()` は既定で拒否する。所有者が今回の認証経路、料金条件（利用枠や追加課金の有無）、共有範囲（本文と参照可能なファイル）を確認し、実行を承認した場合だけ送信する。認証経路または料金条件が不明なら `unknown` として停止する。アダプタは確認結果を呼び出し側から受け取り、秘密の値を取得・出力しない。

以下はリポジトリ直下から読み込む例。呼び出し側は今回の送信に対する所有者の確認結果を渡す。承認済みのインスタンスを別の送信に使い回さない。

```js
import { createCodexAdapter } from "./packages/codex-adapter/index.mjs";

async function sendOnce(prompt, review, signal) {
  const codex = createCodexAdapter({
    cwd: "/path/to/dedicated-repo",
    authConfirmed: review?.authConfirmed,
    costConfirmed: review?.costConfirmed,
    executionApproved: review?.sharingConfirmed === true && review?.executionApproved === true,
  });
  return codex.send({ prompt, signal });
}
```

- `executionApproved` が真偽値の `true` 以外なら `EXECUTION_NOT_APPROVED`、`authConfirmed` と `costConfirmed` のいずれかが `true` 以外なら `AUTH_OR_COST_UNKNOWN` で起動前に拒否する。
- `cwd` は必須。省略や空白だけの文字列では CLI を起動せず、`send()` は `CWD_REQUIRED`、`probe()` は `{ available: false }` を返す。
- `probe()` は送信承認なしで `codex --version` を実行し、成功時に `{ available: true, version }` を返す。失敗や空出力は `{ available: false }`。認証経路や料金条件の確認には使えない。

## 成功条件と停止

`send()` は `codex exec --json --ephemeral -s read-only -` をシェルなしで起動し、本文を標準入力だけに渡す。標準出力の上限は合計 8 MiB。正常終了し、[JSONL イベント](https://developers.openai.com/codex/noninteractive/) に失敗や不正な終端がなく、最後に `turn.completed` がちょうど1件ある場合だけ、`item.completed` に含まれる最後の `agent_message` の本文を返す。本文がないか空白だけなら `NO_MESSAGE` となる。

送信エラーは `CodexAdapterError.code` で区別する。終端欠落は `INCOMPLETE_TURN`、重複、終端後の追加イベント、未知の `turn.*` は `UNKNOWN_TURN`、終端前の `turn.failed` や `error` は `TURN_FAILED`。ほかに `EXIT`（終了コードは `exitCode`）、`INVALID_JSONL`、`TIMEOUT`、`CANCELLED` などがある。自動再試行はしない。

両操作の `timeoutMs` は既定で 120 秒（120000 ミリ秒）。タイムアウト時や送信中のキャンセル時には直接起動したローカルプロセスに SIGKILL を送る。子孫プロセスの停止は保証しない。**ローカルの kill と遠隔ターンの停止は別の操作である。** 遠隔ターンの停止や完了を確認できない限り、結果は `unknown` として扱い、同一セッションで再送しない。

## 制約と安全性

セッション継続とストリーミングは未対応。app-server 移行時は呼び出し側の `probe` と `send` を入口に残し、CLI 起動と JSONL 解析を接続初期化、スレッド管理、ターン開始・通知処理・中断に置き換える。

`command`（既定は `codex`）と `cwd` は信頼できるローカル設定で固定する。読み取り専用でもファイルの参照は可能なため、秘密を含まない専用リポジトリを使う。認証は公式 CLI に任せ、資格情報を保存しない。標準エラーは破棄し、本文や生イベントをログに残さない。応答は信頼できないテキストとして扱う。
