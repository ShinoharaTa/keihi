# pwa/

PWA（Vite + Preact）。docs/mvp-plan-v0.1.md の T1-12（撮影・送信待ち）・T1-13（共有シート）。

- `npm run build` で型検査 → `pwa/dist/` にビルド（画面: `vite.config.ts`、service worker: `vite.sw.config.ts` → `dist/sw.js`）→ gzip の予算を確認（初回に読む分〈index.html・それが直接読む js/css・sw.js〉の合計が 60KB 以内。動的 import の遅延チャンクは合計に入れず 1 本ごとの上限: どれも 20KB。お金の画面は 1 画面 1 チャンクで、共通の計算は model。例外を作るなら `tools/dev/build.ts` の `LAZY_LIMITS`）。
- `pwa/dist/` は web（`src/web/routes/static.ts`）が認証の後ろで配信する。
- `src/capture/form.ts`・`src/queue/{queue,share}.ts` は純関数・抽象化した保存先だけで書き、`test/unit/pwa-*.test.ts` で node:test から試す。
- 描画は Preact のテキストだけ（innerHTML 等は使わない。`npm run lint`）。
- 画面は URL（`#/home`・`#/txns`・`#/review/queue` など。表は [docs/DESIGN.md](../docs/DESIGN.md)「移行先」）で決まる。対応は `src/nav/route.ts`、履歴の操作は `src/nav/router.ts`。
- 色・字・角丸・余白は `src/style.css` の先頭の共通トークンだけを使う。部品は `src/ui/`（ボタン・選択・見出し・通知・保存していない入力の退避）。
