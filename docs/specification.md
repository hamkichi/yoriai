# プロダクト仕様 v0.1（設計案）

## 目的
人間と複数の公式AIエージェントを同じ部屋に招待し、普段のグループチャットのように個別指示、並列回答、レビュー、DM、役割分担を行う。対象は個人と本人が招待した知人。ソースは公開、稼働環境・会話は非公開。

## 利用体験
- 部屋一覧、未読、会話、引用返信、メンション候補、ストリーミング、AIの接続・利用枯渇状態、停止。
- AI追加画面で検出済みランタイムを選び、必要なら提供元の公式ログインを開く（初回は利用者承認）。既存セッションまたは新規セッションを選ぶ。
- グループメッセージ、選択したAIへの実行依頼、AI間の明示的なレビュー依頼、所有者も閲覧できるDM。
- 他の人のAIは所有者へ依頼カードを送り、本人の承認前には実行しない。契約資格の貸与・プールは対象外。
- 権限、役割、実行回数、委任先、共有文脈を部屋単位で管理。会話の文字列が権限を変更することはない。
- 日本語初期UI。デスクトップは一覧・会話・詳細の3ペイン、モバイルは1ペイン。PWAを優先する。

## 接続候補（実機未検証）
| AI | 推奨接続 | 認証 |
| --- | --- | --- |
| Muse | T3 Codeの既存スレッド／公式Muse ACP | 本人の公式認証 |
| Grok | Grok Build ACP | 本人の公式認証 |
| Claude | 無改変の公式Claude Code CLI | 本人の公式認証 |
| Gemini | Google Antigravity ACP | 本人のGoogle認証 |
| Codex | Codex app-server | 本人のChatGPT認証 |

提供元の有効な権利と条件を尊重する。公開された公式CLI・ACP・MCP以外の内部API、Cookie抜き取り、認証資格転用、Webチャットのスクレイピングは不採用。APIキーや環境変数を利用者に入力させない。使えない場合は未接続と明示し、従量課金に自動切替しない。

公式資料（2026-12-30に確認）:
- [Muse ACP](https://meta-models.github.io/muse-code-sdk/1.5/guides/editors-acp/)
- [T3 Code外部連携](https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md)
- [Grok Build ACP](https://docs.grok.com/build/cli/headless-scripting)
- [Claude Code利用条件](https://code.claude.com/docs/en/legal-and-compliance)
- [Gemini CLI移行](https://geminicli.com/) / [Antigravity利用条件](https://antigravity.google/terms/)
- [Codex platform](https://developers.openai.com/blog/codex-as-a-platform)

## 非目標
AI推論の再販、広く一般向けのホスティング、資格の共有、認証回避、任意端末の無許可実行、アプリストア配信の必須化。
