# Dockerで試す場合（実Compose未検証）

普段の試用には[ネイティブNodeの手順](../README.md)を使ってください。以下は既にDockerが使える人向けの**任意の実機確認手順**です。実際にコンテナが起動したことや、永続化・削除がこの環境で成功したことを示すものではありません。

## 確認した構成

- ビルド・実行の両ステージとも [Docker Official Image: Node](https://hub.docker.com/_/node) の `24-bookworm-slim` をマルチアーキテクチャのインデックス `sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202` に固定。2026-12-30に[公式タグ情報](https://hub.docker.com/v2/namespaces/library/repositories/node/tags/24-bookworm-slim)で確認（linux/amd64、arm64/v8、ppc64le）。固定は実ビルド試験の代わりにはなりません。
- ビルド段にはフロントエンドのソース・依存マニフェストだけをコピー。実行段にはビルド済みWeb、Hub、routerとcodex-adapter（Mock含む）をコピーします。DB・ホーム・資格情報はコピーもマウントもしません。
- 実行ユーザーは非root、ルートFSは読み取り専用。DBは専用の名前付きvolume、ホストへの公開先は `127.0.0.1:4318` のみです。`--compose-listen` は専用イメージ内でのみ使います。
- [Dockerのポート公開に関する注意](https://docs.docker.com/engine/network/port-publishing/): Engine 28.0.0未満ではlocalhost公開でも同じL2ネットワークから到達できる場合があります。**Docker Engine 28.0.0以上・ローカルdaemonのみ**を対象にします。同じDockerネットワークに他のコンテナを追加しないでください。

## 手元で確認する手順

1. ネイティブHubを停止して4318が空いていることを確認します。`docker version` の **Server** が28以上、`docker compose version` が利用でき、現在のDocker接続先が自分のPCのdaemonであることを確認してください。リモートcontext、SSH/TCP先、外部向けポート転送は使いません。
2. リポジトリ直下で、この試験にしか使わない**未使用の**プロジェクト名を決めます。以下では例として `yoriai-rc-test` を使います。`docker compose -p yoriai-rc-test ps -a` と `docker volume ls --filter name=yoriai-rc-test` で既存のコンテナやvolumeがないことを確認します。既に使われていたら、以下の全コマンドで別の未使用名に統一し、既存のものに手を触れないでください。
3. 次を実行します。初回は公式イメージとnpmパッケージを取得するためネット接続が必要です。

   ```sh
   docker compose -p yoriai-rc-test up --build --wait
   docker compose -p yoriai-rc-test ps
   ```

4. healthyと `127.0.0.1:4318` の公開先を確認し、同じPCで <http://127.0.0.1:4318/healthz> が `{"ok":true,"mode":"mock-local"}` を返すことを確認。<http://127.0.0.1:4318/> で試験用の部屋と発言を作ります。エラーなら `docker compose -p yoriai-rc-test logs hub` を手元で確認します。外部公開や権限追加で解消しないでください。
5. `docker compose -p yoriai-rc-test down` で止め、`docker compose -p yoriai-rc-test up --wait` で再開。**同じ部屋と発言が残る**か確認し、再び同じ `down` で止めます。通常の停止ではvolumeを残します。
6. **合成データを入れたこの試験用volumeだけを消去するときに限り**、プロジェクト名・volume名を再確認して `docker compose -p yoriai-rc-test down --volumes`。確かめる必要があれば同じ `up --wait` で開き直し、部屋が空であることを確認。終了時はこのテスト用プロジェクトだけを片付けます。ネイティブの `data/hub/` とは別物です。全volumeの一括削除は不要です。
