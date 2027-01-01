# keihi ドキュメント

keihi は個人事業主向けの PWA です。領収書の取り込みと確認、freee への連携、口座明細の分類、資金繰りの見通しに使います。旧計画の M0〜M5 は実装済みです。会計サービスは freee スタンダードへの切り替えを決定し、2026 年分の申告は MF、2027 年分からの帳簿は freee を使う方針です。

## 目的別の入口

| 目的 | 読む資料 |
|---|---|
| 画面を設計・レビューする | [デザインシステム](DESIGN.md)（段階刷新の目標と受け入れ条件） |
| 明細や「今日使えるお金」の仕組みを調べる | [口座・明細・資金繰り](cashflow.md) |
| 要件と作業範囲を確認する | [要件 v2](requirements-v2.md) と [実装計画 v3](mvp-plan-v3.md)（進捗は記載日時点） |
| サーバーを構築・更新する | [デプロイ手順](../DEPLOYMENT.md) |
| 日常操作や障害対応を調べる | [運用資料一覧](ops/)・[操作手順](ops/procedures.md)・[バックアップ](ops/backup.md)・[復旧訓練](ops/restore-drill.md) |

## 過去の調査・設計資料

[初期実装の見取り図](current-system.md) は資金繰り機能を追加する前の記録です。以下の比較や提案には採用を見送った案も含みます。税務上の判断は税理士に確認してください。

| ファイル | 内容 |
|---|---|
| [legal.md](legal.md) | 電帳法・青色申告・申告経路・インボイス（出典 URL、税理士確認事項、実装要件 R1〜R22） |
| [architecture.md](architecture.md) | MF/freee API 比較、スコープ案、パイプライン、保存・バックアップ、未決 Q1〜Q9 |
| [mcp.md](mcp.md) | keihi MCP サーバー設計（127.0.0.1:8796、ツール一覧、提案ライフサイクル、freee プロキシ範囲、未決 K1〜K14） |
| [freee-codex.md](freee-codex.md) | freee スタンダードへの切り替え推薦と freee 版 PoC（F1〜F16）、Codex（ChatGPT 認証）を `codex exec` で自然言語の受け口にする設計、未決 Y1〜Y14 |
| [transactions.md](transactions.md) | MF に自動取得した入出金明細の API/MCP 対応、自然言語での振り分け（U10）、明細と領収書の照合、M6/M7 案、未決 P1〜P10 |
| [plans-comparison.md](plans-comparison.md) | MF / freee 個人プラン別の API・証憑上限・電帳法対応・料金改定・解約後の保持、移行比較（推薦: MF 継続） |
| [mvp-plan.md](mvp-plan.md) | **v2（freee + MCP 前提）**。MVP のマイルストーンとタスク、未決と決める時期の対応表、置いた判断 D1〜D13、PoC 結果による分岐 |
| [a2ui-review-ui.md](a2ui-review-ui.md) | A2UI の現状、確認カード + Gemini 質問カードの設計、対話の状態管理・費用・監査ログ・プライバシー、未決 U1〜U9 |
| [classification-ocr.md](classification-ocr.md) | Kev の裏取り、科目分類方式、Gemini のデータ取扱い、ローカル OCR 比較 |
