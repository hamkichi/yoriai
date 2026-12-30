# ローカルHub API・Web UI（Sprint 1c）

Node 24 LTS（24.24.0で検証）、単一所有者、HTTP/SQLite/返信固定のMock。認証・権限を持つ実環境向けサービスではない。同じ端末にいる別のプロセスはAPIを呼び出せるため、合成データだけで試す。既存デモとはポート/データが別。経路は `/api/rooms` 配下に固定。CORSは提供しない。サーバーは生成本文をコマンドとして扱わず、CodexアダプターをMockモードに固定する。

## 起動と保存
- Node 24 LTSのリポジトリ直下で `npm ci` → `npm run build` → `npm start`。ブラウザで http://127.0.0.1:4318/ を開く。APIのみなら従来の `npm run hub` も使用可能。待受は127.0.0.1:4318のみ。既定DBは `./data/hub/hub.sqlite`（Git管理外）。`npm run hub -- --data-dir <専用ディレクトリ>` で保存先を変更可能。既存の別アプリのDBを置かない。POSIXでは専用ディレクトリは所有者のみ（0700）、既存のDB/WAL/SHM/journalも所有者のみ（0600）が必要。広い権限・所有者違い・リンクを見つけた場合は勝手に変更せず起動を拒否する。Windowsではファイル種別のみを確認するため自分専用のアクセス制御済みフォルダを使う。
- 別の方法：`docker compose up --build`。公式Nodeイメージとフロントエンドの依存取得には初回ネットワーク接続が必要。実Compose起動とイメージdigestの固定はSprint 1dで確認予定。ユーザー所有のデータ・ホーム・資格をマウントしない。Dockerfileは許可したソースのみをコピーし、非rootで起動する。コンテナ内での待受だけをcompose用フラグで変更し、ホスト側公開を `127.0.0.1:4318:4318` に固定。コンテナ同士のネットワークも信頼境界内に置く。公開ポートの変更・外部ネットワーク接続禁止。ネイティブとコンテナを同時に起動しない。
- 停止：Ctrl+C。コンテナ削除（履歴保持）は `docker compose down`。消去する場合のみ、停止後にネイティブでは上記**専用**ディレクトリのDB・WAL/SHMだけを削除、Dockerではプロジェクトディレクトリから `docker compose down --volumes`（この構成の履歴を全消去）。DB内容は平文で、E2EEや保存時暗号化の機能はない。

## 型（JSON）
```ts
type Room = { id:string; name:string; createdAt:string };
type Member = { id:string; roomId:string; name:string; kind:"human"|"agent";
                active:boolean; ownerId?:string; role?:string };
type Message = { id:string; roomId:string; seq:number; createdAt:string;
                 senderId:string; kind:"human"|"mock"; text:string;
                 targets:string[]; replyTo:string|null };
```
room IDはサーバー発行UUID、時刻はUTC ISO。MockメンバーIDは部屋ごとに異なる。人間は固定のowner。POSTは完全一致のOrigin（http://127.0.0.1:4318 または localhost版）およびContent-Type: application/jsonが必須。ブラウザーは同一オリジン経由。他のOriginを許可しない。下の例はローカルのテスト用。

```sh
curl http://127.0.0.1:4318/healthz
curl -H 'Origin: http://127.0.0.1:4318' -H 'Content-Type: application/json' \
  -d '{"name":"作戦会議","requestId":"room-1"}' http://127.0.0.1:4318/api/rooms
```

| メソッド | パス | 入力 → 結果 |
| --- | --- | --- |
| GET | /healthz | {ok:true, mode:"mock-local"} |
| GET | /api/rooms | {rooms:Room[]}。作成順、最大64部屋 |
| POST | /api/rooms | {requestId,name} → {room:Room,duplicate:boolean} |
| GET | /api/rooms/:id/members | {members:Member[]}。現在は本人と2体のMock固定 |
| GET | /api/rooms/:id/messages?after=0&limit=50 | {messages:Message[],after:number,hasMore:boolean}。部屋内で単調増加するseq、limitは1–100 |
| POST | /api/rooms/:id/messages | {requestId,text,targets:string[]} → {messages:Message[],duplicate:boolean}。**今回**生成された人間発言と返信だけ |

requestIdは利用者が新規操作毎に生成する1–80桁の英数・ハイフン・アンダースコア。部屋作成のIDは全体、送信のIDは部屋単位。同一requestId＋正規化済み内容の再送は200で同じ結果、新規作成は201、異なる内容は409。対象IDの重複は除き、部屋のメンバーIDだけを受理。本文の @ は単なる文字列。最大本文2,000 UTF-16コード単位、部屋名80、HTTP入力16 KiB、部屋あたり10,000発言。間違った入力・権限は400/403/404/413/415、上限は429。エラー本文は {error:string}。一覧・履歴はサービスが持つ合成データのみ。利用者ID・送信者・予算をHTTP入力から受け取らない。部屋・発言・Mock返信・冪等キーをSQLiteの同期トランザクションで保管し、途中の例外では巻き戻す。

日本語UIは同一オリジンのビルド済みファイルだけを配信し、部屋ごとの履歴をAPIでページングする。サービスワーカーはルートページのオフライン時案内のみを提供し、APIを処理せず、会話・資材をキャッシュしない。明示的に選んだ宛先だけを送信し、送達未確定時の再確認は同じ操作番号を使う。実AI認証・実行・ストリーム、DM、外部参加、スマホからの遠隔接続は未提供。

## Codex (Mock) の非同期依頼

- 既存クライアントのため通常のメンバー一覧は従来どおり。GET `/api/rooms/:id/members?include=codex` で追加の宛先を取得する。
- 明示選択した人間発言に `job` が付く。IDは発言IDと同じ。履歴の再取得でも現在の状態を返す。実接続情報は常に `mode:"mock", connected:false, billingSafety:"unknown"`。同一部屋の保留は1件まで。未承認中は `review.available` が真の場合だけ承認用token・expiresAt（Unixミリ秒）・digestを返す。これはローカルの操作確認専用で、本人認証の機能はない。
- POST `/api/rooms/:id/jobs/:jobId/approve` には `{"token":"…"}`、同じパス末尾の `cancel` には `{}` を送る。成功は `{job}`、状態競合・期限切れは409。再送せず履歴を取得する。
- awaiting_owner → running → completed / failed / unknown。未承認の取消はcancelled。実行中の停止はstoppingを経て終端が中断ならcancelled、完了ならcompleted。終端不正・切断・15秒以内に終端なし・実行中のHub再起動はunknown。completedのみ返信を履歴末尾に追加する。元の送信の再確認は非同期返信を含まない。
- DBは起動時にv1からv2へ更新。1つのDBは1つのHubだけで開く。承認情報はメモリ上のみ。詳細は[アダプタ](codex-adapter.md)を参照。
