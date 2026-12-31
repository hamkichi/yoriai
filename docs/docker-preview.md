# ローカルMockをDocker Composeで試す

[READMEの起動手順](../README.md)でUIとHubをまとめて起動します。アプリ用の設定ファイルやホスト側のNode.jsは不要です。

## 確認した構成

- ビルド・実行の両ステージとも [Docker Official Image: Node](https://hub.docker.com/_/node) の `24-bookworm-slim` をマルチアーキテクチャのインデックス `sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202` に固定。2026-12-30に[公式タグ情報](https://hub.docker.com/v2/namespaces/library/repositories/node/tags/24-bookworm-slim)で確認（linux/amd64、arm64/v8、ppc64le）。固定は実ビルド試験の代わりにはなりません。
- ビルド段にはフロントエンドのソース・依存マニフェストだけをコピー。実行段にはビルド済みWeb、Hub、routerとcodex-adapter（Mock含む）をコピーします。DB・ホーム・資格情報はコピーもマウントもしません。
- 実行ユーザーは非root、ルートFSは読み取り専用。DBは専用の名前付きvolume、ホストへの公開先は `127.0.0.1:4318` のみです。`--compose-listen` は専用イメージ内でのみ使います。
- [Dockerのポート公開に関する注意](https://docs.docker.com/engine/network/port-publishing/): Engine 28.0.0未満ではlocalhost公開でも同じL2ネットワークから到達できる場合があります。**Docker Engine 28.0.0以上・ローカルdaemonのみ**を対象にします。同じDockerネットワークに他のコンテナを追加しないでください。

## 起動・再開を確認する

1. `docker version` の **Server** が28以上、`docker compose version` が利用可能であることを確認します。リモートcontext、SSH/TCPでの接続、外部向けポート転送は対象外です。4318番がすでに使用中なら、他のプロセスを強制終了せず、自分が起動したネイティブHubなどを先に停止します。
2. リポジトリ直下で `docker compose up --build --wait`。初回のみビルドにネット接続が必要です。`docker compose ps` でhealthyと公開先 `127.0.0.1:4318`、<http://127.0.0.1:4318/healthz> で `{"ok":true,"mode":"mock-local"}` を確認できます。
3. <http://127.0.0.1:4318/> で合成データの部屋を作り、宛先「設計係」を選択して発言します。選んだMockだけから返信が表示されます。停止は `docker compose down`。同じフォルダー・同じComposeプロジェクト名で `docker compose up --wait` すると部屋・履歴が残ります。更新時はバックアップを取ってから `docker compose up --build --wait` してください。

## バックアップと初期化

履歴はコンテナ内の `/app/data/hub` にマウントしたプロジェクト専用の名前付きvolumeに平文で保存します。ブラウザを閉じても消えません。ネイティブ版の `data/hub/` とは別です。フォルダー名やComposeのプロジェクト名を変えると別volumeになるので、部屋が空に見える場合はまず名前を確認してください。

- バックアップは `docker compose stop hub` でHubを停止してから。自分だけが読める新規の空フォルダーをローカルに用意し、`docker compose cp hub:/app/data/hub/. <バックアップ先>`（山括弧部分を実際の場所に置換）でDB・補助ファイルをまとめてコピーします。これは `down` せず停止中コンテナを残した状態で行います。コピー後は `docker compose up --wait` で再開できます。
- 検証データを**意図的にすべて消す場合だけ**、プロジェクト名と対象volumeを確認して `docker compose down -v`。普段は `-v` を付けません。共有・別プロジェクトのvolumeを削除するコマンドは不要です。

## 検証の範囲

公開リポジトリの[Compose smokeジョブ](https://github.com/hamkichi/yoriai/actions/workflows/compose-smoke.yml)は標準Linuxランナーで、対象PRのheadを取得し、実Engineの版とComposeの版、build/up、公開ポート・権限・データマウント、health・UI配信、Mockの返信、down/up後の履歴、一時プロジェクトの削除を確認します。実AIへの接続やメール送受信はしません。CIの合否は対象headのrunで確認してください。ローカルPCのDocker Desktop各版での動作を保証するものではありません。
