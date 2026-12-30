# 生成りと藍 — Web UI設計
Sprint 1bでReact＋Vite＋PWAを使う。Radix Primitivesはアクセシビリティの動作に限定し、スタイルはCSS Modules＋CSS変数、アイコンは線幅を揃えたLucideのみ。Sprint 0のMock画面はルーティングの試作品で、以下の画面デザインの完成例ではない。

| 用途 | トークン | 値 |
| --- | --- | --- |
| 背景・面・沈んだ面 | bg / surface / inset | #F5F0E6 / #FBF8F1 / #EDE5D5 |
| 墨・弱い文字 | ink / muted | #23201B / #6B6455 |
| 主色・自分の吹き出し | indigo / mine | #1F4E79 / #DCE7F0 |
| 朱（未読・警告）・罫線 | alert / rule | #C73E2C / #D8CFBB |

相手の吹き出しは面＋罫線。色だけに頼らず発言者・状態を文字でも示す。4pxグリッド、吹き出し12px・入力とボタン8px・小要素4px。本文15px/1.6はHiragino Sans・Noto Sans JP・Yu Gothicを優先、見出しのみ明朝系。モーション120–180ms、reduced motionに配慮する。明色から仕上げる。

既定パレット・生の色や寸法の散在・グラデーション・グラス効果・シャドウの多用・入れ子カード・絵文字アイコン・無意味なバッジ・弾性アニメーションを避ける。正式UIをレビューする際はキーボード操作、表示幅、可読性、誤メンション防止も実ブラウザで確認する。
