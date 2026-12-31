# Grok ACP v1：既存の合成試験との違い

公式資料の確認日：2026-12-31 JST。Grok Buildの実機を動かした記録ではありません。Google向けに作った[合成transport](google-acp-fixture.md)に、**認証方式を申告する固定Node peer**を加えています。Hub・UI・通常起動の設定は変えません。試験が使うのは2種類の固定例文とパイプだけです。

| 項目 | Grok側の根拠と区分 | 合成試験の扱い |
| --- | --- | --- |
| 初期化 | **共通**。[公式ACP例](https://docs.grok.com/build/cli/headless-scripting)はstdioのJSON-RPC、protocolVersion 1。サンプルのクライアントはファイル・端末機能を宣言するが、同じ機能が必須とは記載されていない。 | 既存の初期化を再利用し、クライアント機能は空。実環境でこの限定プロファイルを受理するかは未確認。 |
| 認証方式の申告 | **例で確認できる差分**。公式例は初期化応答の方式IDを確認し、ローカルの既存セッションなら `cached_token`、キー経路なら `xai.api_key` を選択し得る。その後 `authenticate` に選んだIDと `headless: true` のメタデータを送る。Googleの[公式ACP資料](https://antigravity.google/docs/ide/extensions/acp/)が示すIDとは異なる。2iのGoogle **fixture** は認証方式なしであり、Google実機に認証がないという意味ではない。 | IDが申告されることとログイン成功を区別する。Grok **fixture** は既知のキャッシュ方式だけを模擬選択し、空の成功結果を返す。名前表示・空の結果は試験上の限定形で、実Grokの全応答形ではない。空・キーのみ・未知の方式・重複・余分な属性・失効・エラーでは本文を渡さず停止する。実トークンやキーは所有も要求もせず、キーへのフォールバックもない。 |
| セッション | **共通**。同じ公式例で `session/new` に作業場所と空のMCP一覧を指定し、応答のsessionIdを使う。 | 架空の固定パスだけを渡す。会話×AI×世代に束縛した一回券、ジョブごとの新規パイプ・新規セッション、再開なしを維持。 |
| プロンプト／応答 | **共通**。token方式選択後にテキストを `session/prompt` へ渡す。本文断片は `session/update`、完了情報は元のリクエストに返る。 | 通常例と同じ処理。別session・想定外の通知は未確定、1回送ったジョブは再試行しない。 |
| 権限要求 | Grokの当該公式例に詳細な権限要求・拒否ペイロードはなく、Grok固有の差分は**未確認**。[ACP v1の権限要求](https://agentclientprotocol.com/protocol/v1/tool-calls)と既存fixtureの拒否を使用。 | 選択肢を許可せず、拒否結果が子に届いたことを試験する。実Grok内部のツールや設定をこれで無効化できるとはみなさない。 |
| キャンセル | [ACP v1](https://agentclientprotocol.com/protocol/v1/prompt-turn)の取消は通知、完了確認は元promptの応答。Grokの例には実際の取消交換がなく、Grok固有の動作は**未確認**。 | 2iの処理を共有。取消通知を1回だけ送り、対応する取消終端のみを採用。正常完了との競合・期限後の終端をそれぞれ完了／未確定として試験する。 |
| 終端 | **共通部分**はpromptの完了情報と本文の分離。公式例は文字数安定も待つが、Grokが常に終端後に本文を出すことや、その待機で完了を保証することまでは示していない。Grok固有の全終了理由・遠隔停止は**未確認**。 | タイマーで文字数が安定しただけでは成功にしない。共通の厳格なend_turn／refusal／cancelled判定・EOF・正常終了を通す。矛盾・不明はunknown。 |

実行は `node --test tests/acp-fixture.test.mjs`。[固定peer](../tests/fixtures/acp-peer.mjs)内で既存の往復に認証方式の申告と確認を一段挟むだけで、Grok専用の別transportはありません。試験コードはキー環境変数・設定・アカウントファイルを参照しません。方式名を送ったことは本人性や料金の証明ではありません。[Grokの料金条件](https://docs.grok.com/build/agents-window/help/account-and-billing/overages)にはモデルや契約ごとの差があり、追加請求や既存クレジット非消費をこの試験から判断できません。実CLI互換・OAuth・実アカウント・実課金・遠隔停止・実機では未検証です。実接続には別の所有者判断が必要で、実機の先頭候補はCodexのままです。
