# 手元のAIアカウントを使う接続候補

公式資料確認：2026-12-31 JST。以下は**設計調査**です。YORIAIのHubはMockのままです。実CLI起動・認証・資格へのアクセス・実送信・料金確認はしていません。

| 提供元 | キーを入力しない公式経路 | YORIAIでの判断 |
| --- | --- | --- |
| Google Gemini | あり。個人Googleアカウントで公式Antigravity CLIにログインし、そのランタイムをACPから使う | 次の**合成**試験の第一候補 |
| Grok | あり。公式Grok Buildの端末ログインとACP | 合成試験の第二候補。契約・モデルごとの課金差に注意 |
| Claude | 公式Claude Codeを本人が契約枠で使う経路はある。第三者製品がClaude.aiログイン・契約枠を提供する一般許可はない | 自動接続は採用しない。本人の公式画面での手動利用と区別する |

ここでの「経路あり」は、このアプリによる実行許可ではありません。どの経路も、普段使っているWebチャットの履歴・記憶・人格をインポートするものではありません。実接続の先頭は引き続きCodexです。個人Museの手動メール下書きは別機能で、有料のMuse Codeも採用しません。

## Google：公式ランタイムのUIになる

個人向け旧Gemini CLIの対象枠は2026年6月18日に提供終了と告知されています。企業ライセンスや有料APIキーの経路まで終了したわけではありません。[Googleの移行案内](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)

Googleは無改変の公式ランタイムを第三者UIから呼ぶことを認めています。契約資格を外部で使うこと、外部の推論基盤として転用すること、他人と枠を共有することは別です。公式 `agy acp` はACP v1・標準入出力で動き、端末での既存ログインを再利用できます。認証方式名 `oauth-personal` は企業ログインにも使われるため、名称だけで本人の個人枠とは判定できません。[利用範囲のFAQ](https://antigravity.google/docs/faq/)・[ACPと認証方式](https://antigravity.google/docs/ide/extensions/acp/)

個人Free/PlusはAIクレジットによる超過利用の対象外。対象の有料Pro/Ultraでは、超過利用がオンなら基本枠の後に既存クレジットを消費し、オフなら更新を待ちます。CLIにはアプリ設定から継承される場合があります。Cloud課金、APIキー、組織枠、接続先の上書きはこの個人向け候補の対象外です。[Googleの料金・超過利用](https://antigravity.google/docs/plans/)

## Grok：選んだモデルまで確認する

[合成peerでの差分試験](grok-acp-fixture.md)では、公式例で確認できる認証方式IDの交換だけを模擬します。実認証やモデル利用はしません。

公式CLIはブラウザでの本人ログインをサポートし、他のアプリから `grok agent stdio` を使えます。本文は `session/update`、終了情報は元の `session/prompt` の応答に届きます。キーによる認証も別にあるため、実効の認証方法・モデル・接続先が不明なら使いません。継続・再開や作業ディレクトリの共有を既定にせず、新規セッションを会話ごとに分けます。[端末ログイン](https://docs.grok.com/build/overview)・[ヘッドレスとACP](https://docs.grok.com/build/cli/headless-scripting)・[設定上書き](https://docs.grok.com/build/settings/reference)

X Subscriptionでは、対象の他社モデルは最初の依頼から前払い残高を消費し、自社モデルも週枠を超えると前払いの対象になります。新規購入をしないこと、自動追加購入をオフにすること、既存残高を使わないことは別です。旧契約には異なる超過利用条件があります。Grok経由でClaude/Geminiを呼べても、本人のClaude/Google契約を部屋に招待できたことにはなりません。[Grokの超過利用](https://docs.grok.com/build/agents-window/help/account-and-billing/overages)

## Claude：本人の端末利用とログインの仲介を分ける

本人がClaudeの契約で公式CLIまたはAgent SDKを使う場合は契約枠を使う旨が明記されています。一方、Anthropicは、事前承認を受けていない第三者が自社製品のログインや利用枠としてClaude.aiを提供することを認めていません。無改変CLIを条件付きで製品内実行できる説明も、アプリによる資格の取得・代理利用を認めるものではありません。APIキー・クラウド契約への切替はYORIAIの要件外です。ユーザー自身が公式画面で文章を手動で受け渡す場合と、自動返答・停止可能なAIとして参加する場合を混同しません。[契約枠の扱い](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)・[SDKの第三者提供条件](https://code.claude.com/docs/en/agent-sdk/overview)・[Claude Codeの資格利用条件](https://code.claude.com/docs/en/legal-and-compliance)

公式CLIでもAPIキー設定が契約ログインに優先する場合があります。契約枠を超えると、利用クレジットが有効な場合は従量利用に移ります。SDKではストリーミング中の `interrupt()` の後に結果イベントを読みます。中断時の結果種別は一般の実行エラーと同じため、エラーだけを根拠に停止成功と表示しません。事前にキューに入れた次の入力が残るため、一件に複数依頼を詰めません。[認証と料金](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan)・[超過利用](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans)・[中断と結果](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)

## 次に試せること：合成peerだけ

Google候補の限定往復は[合成stdio試験](google-acp-fixture.md)で確認できます。実アカウントには接続しません。

1. 無改変ランタイムの外部UI利用が明記されたGoogleのACP v1から、固定テキストを返すだけの合成peerで試す。Grokは同じACPの候補だが、認証・課金・更新形式はGrokの契約として別に試す。Claudeは対象外。Codexのapp-server用メッセージをACPへ流用しない。
2. 空の専用作業場所で、会話・AI・世代に専用のセッションを作り、同時に一件だけ扱う。本文・共有先・期限・世代に結びついた承認を一度だけ消費する。未対応の機能、別セッションのイベント、余分な権限要求を拒否する。資格をコンテナにマウントしない。ファイル・端末・シェル・Web・MCP・プラグイン・フックの使用を許すことなく分離できるかは、実機では未確認。
3. ACPの `session/cancel` は通知であって停止完了ではない。元のpromptのIDに対応した `stopReason: cancelled` を確認して初めて取消扱い。停止との競合で正常終了した場合は完了、応答なし・切断・不明な終端は未確定とし、自動再送しない。本文断片やローカルプロセスの終了では遠隔停止・請求停止を保証できない。[ACP v1の停止仕様](https://agentclientprotocol.com/protocol/v1/prompt-turn)

## 所有者が判断する範囲

**現状は実接続を保留しても開発を続けられます。** 架空入力だけのMock・分離試験・コード査読は、実アカウントの利用判断を待つ必要がありません。実機の第一候補はCodex、GoogleとGrokは合成試験の候補に限ります。

| 段階 | 判断する内容 | 許されないこと |
| --- | --- | --- |
| 将来のローカル診断 | 公式配布元・版を固定し、対象端末で確認する項目と読取り範囲を示して所有者が選ぶ。実効の認証方式・モデル・接続先・上書きの有無、ツール隔離、契約を確かめられるかを判定する。 | 現行版では実CLI起動ゼロ。将来診断を許可しても、本文の送信・資格の取り込みや公開は許可されない。 |
| 将来の合成文1件の実送信 | 対応実装・査読を終えたうえで、追加請求がなく、**既存の購入済みクレジットも消費しない**ことが実行直前まで確かめられる場合だけ。部屋・AI・セッション世代・宛先・合成文の全文・承認期限を示し、本人がその1件だけを選ぶ。 | 枠の残量や自動追加購入OFFだけでは送信しない。根拠不足・条件変更・承認失効なら外部送信ゼロ、失敗や切断でも再送しない。 |

費用を発生させる変更・外部公開・実メール送受信は、どちらの段階にも含めません。[Codex診断の詳細](codex-adapter.md#実接続前に所有者が確認すること)を参照してください。診断と1件送信のどちらも本版の機能ではありません。

## Sprint 2g：過去の指摘と現行版の照合

対象は [PR #30統合後のmain](https://github.com/hamkichi/yoriai/tree/76e91413633d5c1d42132363a04ae0530ef3ee1b)。下記は他社への接続可否とは別の、ローカルMockの試用条件です。

| 過去の指摘 | 現行版と証拠 | 判断 |
| --- | --- | --- |
| レビュー依頼を初回から500件描画する | [Hubの取得処理](../apps/hub/reviews.mjs)は同じ部屋のカーソルで取得（既定20、要求上限50）。500は書き込み上限。[一覧画面](../apps/web/src/ReviewBoard.jsx)は利用者がボタンを押したときだけ古いページを追加する。[PR #28](https://github.com/hamkichi/yoriai/pull/28) と [PR #30](https://github.com/hamkichi/yoriai/pull/30) で順序・同時追加・再確認を検証済み。 | 初期全件表示は解消。全ページを自分で開けば表示行は増える。仮想スクロールは未実装だが今回の指摘とは別。 |
| ローカルHub文書の旧アンカー | [ローカルHubの起動と保存](local-hub.md#起動と保存)から指す[READMEのバックアップ節](../README.md#ネイティブ版の保存先バックアップ初期化)が存在。[2fの照合記録](https://github.com/hamkichi/yoriai/issues/29#issuecomment-8242115997)は相対リンク22件、うちフラグメント5件で欠落なし。 | 解消。リンクを再変更する必要なし。 |
| mainへのpush時にCompose CIが走らない | [既存workflow](../.github/workflows/compose-smoke.yml)はmain向け同一公開repoの対象ファイル変更PR限定。標準Ubuntu、12分上限、contents:read、資格なしでPRの正確なheadを取得。[PR #30の実run](https://github.com/hamkichi/yoriai/actions/runs/52888325653)は成功し、候補と統合後mainのファイル差分は0。 | **提案：PR検証＋統合後の差分照合を維持。** main pushを一律追加すると同じtreeを二度検証する。直接pushや競合解消で未検証treeが入る運用に変わるなら、検証済みtreeとの比較・非重複実行・最小権限・費用を条件にPMが再判断。設定は変更していない。 |

[GitHub公式の料金説明](https://docs.github.com/en/actions/concepts/billing-and-usage)で、公開repoの標準GitHubホストランナーは無料と確認。非公開化、大型ランナー、保存物や他サービスの追加まで無料とみなさない。
