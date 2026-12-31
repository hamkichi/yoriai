# ローカルHub API・Web UI（Sprint 1c）

Node 24 LTS（24.24.0で検証）、単一所有者、HTTP/SQLite/返信固定のMock。認証・権限を持つ実環境向けサービスではない。同じ端末にいる別のプロセスはAPIを呼び出せるため、合成データだけで試す。既存デモとはポート/データが別。経路は `/api/rooms` 配下に固定。CORSは提供しない。サーバーは生成本文をコマンドとして扱わず、CodexアダプターをMockモードに固定する。

## 起動と保存
- Node 24 LTSのリポジトリ直下で `npm ci --ignore-scripts --no-audit --no-fund` → `npm run build` → `npm start`。ブラウザで http://127.0.0.1:4318/ を開く。APIのみなら従来の `npm run hub` も使用可能。待受は127.0.0.1:4318のみ。既定DBは `./data/hub/hub.sqlite`（Git管理外）。`npm run hub -- --data-dir <専用ディレクトリ>` で保存先を変更可能。既存の別アプリのDBを置かない。POSIXでは専用ディレクトリは所有者のみ（0700）、既存のDB/WAL/SHM/journalも所有者のみ（0600）が必要。広い権限・所有者違い・リンクを見つけた場合は勝手に変更せず起動を拒否する。Windowsではファイル種別のみを確認するため自分専用のアクセス制御済みフォルダを使う。
- 停止はCtrl+C。DBは実ファイルのローカル専用ディレクトリに保存します。同じ場所を複数のHubで開かないでください。専用ロックDBを含め、稼働中にファイルを削除・編集しないでください。履歴は平文です。旧版移行前のコピー・バックアップ・初期化は[README](../README.md#ネイティブ版の保存先バックアップ初期化)の手順を参照してください。
- 主経路は[Docker Compose](docker-preview.md)です。ホストへの公開は127.0.0.1に限定し、イメージのdigestを固定します。ホストはEngine 28+のローカルdaemon、loopback公開だけが対象です。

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

## 個人Museの手動取り込み

メールAPI、ログイン、送受信確認はありません。宛先を入力するのはブラウザだけです。件名は固定、本文は選択した1件のみ。ローカル部は英数字とドット・下線・ハイフン・プラスの組合せ、ドメインは muse.ai のみ。下書きの改行はCRLF、mailto URIはエンコード後2000文字までです。端末によってはそれより短くても開けません。返信本文はUTF-16の2000単位までで、超過・不正な文字列は拒否し切り捨てません。

手動取り込みだけがローカルの `POST /api/rooms/:id/manual-imports` を使います。JSONは `requestId` と本人が確認した `text` のみ。Hubは既存メッセージ表に人間による取り込みとして記録し、返却時に `provenance:"manual-muse"` を付けます。これは返信元の証明ではありません。常に宛先なし、ルーティング・ジョブ作成なし。既存の部屋別操作番号・件数上限を共用し、不明な保存結果は同じ番号・同じ本文で確認できます。DB構造や既存履歴を変更する移行はありません。送信先・下書き・メール資格はHubに送らず、取り込んだ本文のみ通常の履歴として平文保存します。プレビューには合成の文章を用いてください。

## 部屋の役割と明示レビュー（v3）

GET `/api/rooms/:room/review-board` で参加者の表示ラベルと、その部屋の依頼のみを返す。表示ラベルの変更は同じパスの `/labels` へ memberId・label・revision をPOSTする。旧版の上書きは拒否。認可やメンションの経路は既存の固定メンバー情報を使い、ラベルを参照しない。

`/requests` に requestId・sourceId・targetId・type（review）をPOSTし、現在の部屋に実在する発言1件と有効な設計係／レビュー係だけを指定する。依頼種別別・部屋別の操作番号で再確認できる。履歴から推測した宛先や自動連鎖は使わない。依頼は最大500件/部屋。本人操作の `/:reviewId/complete` または `/:reviewId/cancel`（POST、空のJSONオブジェクト）で終端を確定する。完了時の見本応答は依頼状態と同一トランザクションで既存messagesへ追加する。同じ終端は再確認可、反対の終端へは変更不可。タイマーや実CLIは起動しない。保留のまま再起動した依頼は保留で復元する。

v1/v2からv3へ起動時に役割・依頼表を追加。既存の会話・操作番号・手動取り込みの出所は書き換えない。更新前に停止中のDBをバックアップすること。v3を認識しない旧Hubでは開けない。


## 履歴とレビュー一覧の追加表示

`GET /api/rooms/:id/history-window` は新しい50件（limit=1–100）を時系列順で返します。nextBefore があれば、その発言IDを before に指定すると、同じ部屋のそれより古いページを取得できます。従来の messages?after=N は昇順で維持します。レビュー一覧の GET review-board は新しい20件（limit=1–50）から、同じ方式で古い依頼を読み込みます。sourceSeq はHubが同じ部屋の対象発言から求める確定番号です。最新履歴の読み込みには書き込み上限を流用しません。レビュー一覧では新規依頼だけを先頭に追加します。保存済み依頼の再確認では表示中の行をその位置で更新し、未表示の行を先頭に差し込みません。両カーソルはそれぞれ同じ部屋・同じ種類の実IDに限定されます。追加・状態更新で位置をずらすOFFSETや外部通信は使いません。ページングには独自のテーブルを使いません。

## Mock参加者の参加・退室（v5）

「Mockの参加者」にはGemini、Grok、Claude、個人Museの4候補だけを表示します。実アカウントや友達を招待する操作ではありません。この部屋だけに模擬参加者が加わり、「宛先」で明示的に選んだ場合だけ既存の固定返信が保存されます。過去の会話を追加参加者へ送らず、参加自体は発言・ジョブ・メールを作りません。「観察」などの役割ラベルは目印です。追加参加者は専用のguest-mock種別で、役割を変えても構造化レビュー依頼やCodexの承認対象にはなりません。

- GET `/api/rooms/:id/mock-participants`：roomId、部屋のrevision、現在のmembers、固定4件のcandidates（id/name/joined/revision）を返す。候補revisionは未参加0から状態が変わるたび1増加し、部屋revisionはその和。古い応答で新しい状態を上書きしない。従来のmembersとmembers?include=codexは従来どおり。
- POST 同パス：同室のcandidateId、要求するjoined（真/偽）、画面で確認したその候補のrevisionを指定する。状態変更は201。既に同じ状態（未参加の退室を含む）は200・duplicate:true、更新なし。逆向きの古い操作・将来revisionは409。v4の `{candidateId}` は初回参加/参加済みの再確認に対応するが、退室を取り消すことはできない。不明な候補・別室・余分な項目は400、未知の部屋は404。通信失敗時はGETで確認し、自動再送しない。
- 退室後も役割を保持するが、退室中は変更不可。前後とも構造化レビューの宛先は設計係・レビュー係のみ。過去発言の表示名は固定候補名で解決し、別室の名前や履歴は取得しない。
- UIが追加Mockに送る新規発言は、選択時の候補revisionを `targetRevisions`（対象guest ID→revision）に付ける。退室、または選択後の退室→再参加で世代が変わっていたら409、発言も返信も保存しない。宛先は自動で外さず、本人が選び直す。`targetRevisions` のない旧クライアントでは、追加Mock宛ての新規発言は初回参加中（revision 1）に限る。再参加後は世代を確認できないため `409 mock_membership_changed` で全宛先への投稿を拒否する。現行UIで参加状況を読み直し、宛先を選び直す。初期の参加者にだけ送る発言には変更なし。保存済みの同一requestId・同内容は退室後でも保存結果だけを返し、再実行しない。
- v1–v4は起動時に加算移行。v4参加表にactive・revisionを加え、旧参加者は参加済み/revision 1。退室は行の削除ではなく状態遷移で、履歴・操作ID・役割表は書き換えない。旧版に戻す場合は[停止中のバックアップ](../README.md#ネイティブ版の保存先バックアップ初期化)を使う。実プロバイダー参加・友達の招待・遠隔アクセスは対象外。
