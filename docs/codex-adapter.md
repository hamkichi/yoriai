# Codex アダプタ（Sprint 1 スパイク）

ローカルの Connector から、本人が公式 CLI でログイン済みの Codex を単発で呼び出す。Node.js 24 以上で動作し、追加依存はない。以下はリポジトリ直下から読み込む例。

```js
import { createCodexAdapter } from "./packages/codex-adapter/index.mjs";

const codex = createCodexAdapter({ cwd: "/path/to/dedicated-repo" });
const status = await codex.probe();
if (status.available) {
  const controller = new AbortController();
  // 停止操作時に controller.abort() を呼ぶ。
  const reply = await codex.send({
    prompt: "このプロジェクトの構成を要約してください。",
    signal: controller.signal,
  });
}
```

- `probe()` は `codex --version` の結果を `{ available: true, version }` で返す。失敗や空出力は `{ available: false }`。ログイン状態や残り利用枠は判定しない。
- `send()` は `codex exec --json --ephemeral -s read-only -` をシェルなしで起動し、本文を標準入力だけに渡す。正常終了後、[JSONL イベント](https://developers.openai.com/codex/noninteractive/) のうち最後の `item.completed` の `agent_message` 本文を文字列で返す。標準出力の上限は合計 8 MiB。
- 両操作の `timeoutMs` は既定で 120 秒（120000 ミリ秒）。タイムアウトと送信中のキャンセルでは直接起動したプロセスに SIGKILL を送る。子孫プロセスや送信済みのリモート処理の停止は保証しない。
- 送信失敗は `CodexAdapterError.code` で区別する。主な値は `EXIT`（終了コードは `exitCode`）、`INVALID_JSONL`、`NO_MESSAGE`、`TIMEOUT`、`CANCELLED`。自動再試行しない。

## 制約と安全性

セッション継続とストリーミングは未対応。app-server 移行時は呼び出し側の `probe` と `send` を入口に残し、CLI 起動と JSONL 解析を接続初期化、スレッド管理、ターン開始・通知処理・中断に置き換える。

`command`（既定は `codex`）と `cwd`（省略時は親の作業ディレクトリ）は信頼できるローカル設定で固定する。読み取り専用でもファイルの参照は可能なため、秘密を含まない専用リポジトリを使う。送信前に所有者の承認と共有範囲を呼び出し側で確認する。認証は公式 CLI に任せ、資格情報を取得・保存しない。標準エラーは破棄し、本文や生イベントをログに残さない。応答は信頼できないテキストとして扱う。
