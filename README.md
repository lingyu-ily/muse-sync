# Muse-Sync — FFXIV 多人即時合奏網站

專為 FFXIV 演奏玩家打造的多人即時線上合奏廳，採用艾奧傑亞暗色奇幻介面，單一埠號即可獨立自架或部署至 Calagopus / Docker。

## 核心功能

- **完整 28 種 FFXIV 演奏樂器**（繁中／英文雙語）：彈撥與鍵盤（4）、木管（5）、打擊樂（5）、銅管（5）、弓弦（4）、電吉他（5，含 Power Chords 自動五和弦展開）。
- **多套高品質 SoundFont2/3 (`.sf2` / `.sf3`) 發聲引擎、空間殘響與備援合成器**：由 `spessasynth_lib` AudioWorklet 原生驅動，預設預載 5 套精選高品質音色庫（預設為 **MuseScore General `.sf3`**，另含 **GeneralUser GS v2.0**、**FluidR3 GM**、**ChoriumRevA**、**TimGM6mb**），並支援伺服器按需下載快取 **Arachno 1.0 (148MB)**、**SGM-V2.01 (236MB)**、**FluidR3 無壓縮立體聲 (142MB)** 等旗艦音色；內建瀏覽器 IndexedDB 多音色快取、多組自訂 `.sf2`/`.sf3` 匯入管理、本地私密樂器試聽、空間殘響 (Reverb) 強度調整與 Web Audio 備援合成器。
- **多元演奏輸入與可開關力度支援**：
  - **Web MIDI API**：裝置選擇、熱插拔偵測、頻道篩選、延音踏板 (CC64)、滑音輪 (Pitch Bend)、**可開關動態力度感應**（支援輕柔／線性／沉穩曲線，關閉時可自訂固定力度值 1–127）。
  - **FFXIV 原版 3 八度限制開關 (C3–C6)**：預設開放完整 88 鍵 MIDI 音域，可一鍵切換為 FFXIV 原版音域。
  - **電腦鍵盤與虛擬鋼琴**：支援「標準鋼琴鍵位」與「FFXIV 演奏鍵位」切換，以及底部可收合互動式 61/88 鍵虛擬鋼琴。
- **房間機制與 FFXIV 風格合奏同步**：
  - 免註冊訪客暱稱制，支援公開房間大廳、房間代碼與邀請連結直連、私密密碼房、人數上限（2–16，預設 8）、房主管理（鎖房、踢人、轉移房主）與演奏者／聽眾切換。
  - **合奏準備確認 (Ready Check)**、**倒數預備拍 (Count-in)**、**伺服器校時共用節拍器**、以及各成員延遲 (ms) 顯示。
- **樂譜上傳與多人同步跟彈**：
  - 支援上傳 `.mid` / `.midi`、`.musicxml` / `.mxl`、**`.pdf` 樂譜（五線譜 Audiveris ＋ 簡譜 PyMuPDF/OpenCV 雙引擎離線自動分流）**、**簡譜圖片（`.png` / `.jpg` / `.webp`）** 與 **純文字簡譜匯入**；簡譜辨識完成後支援**左右對照原譜快速校正**（調整調號／拍號／BPM 與微調音符文字並即時同步全房）；房間內採暫存曲單制，房主可選擇開放全員上傳與控播。
  - **三種即時顯示模式**：60fps **瀑布式音符**（支援一鍵「專注模式」收合左右側欄，全寬精準對齊 61/88 鍵虛擬鋼琴）、**五線譜**（VexFlow 自動單譜表／鋼琴大譜表，支援暗底／象牙譜紙切換）、**簡譜**（支援固定調 `1=C` 與首調自動／手動移調）。
  - **自由分軌、本地伴奏與彈一步走一步 (Wait Mode)**：成員各自認領音軌，未選音軌可透過本地 SoundFont 播放原曲伴奏；提供**個人步進練習**（可一鍵對齊房間）與房主可啟動的**全房共等合奏模式**，完整相容 FFXIV 3 八度限制自動摺疊、A–B 小節循環、調速（25%–150%）與開播預備拍。
- **聊天室、獨立混音與本地錄音**：
  - 即時文字聊天室（含系統通知與合奏快捷語按鈕）。
  - 每位成員獨立音量推桿、靜音 (Mute)、獨奏監聽 (Solo) 與即時發聲動態顯示。
  - 本地合奏錄音匯出，支援無損 **WAV** 與 **WebM (Opus)**。

---

## 本機開發與啟動

需求：Node.js 20+（建議 22 或 24）

```bash
# 1. 安裝套件
npm install

# 2. 下載精選高品質 SoundFont 套件（預設 core 5 件組 ~125MB，可選 :lite 或 :full）
npm run setup:soundfont
# 若想一併預載旗艦大檔 (Arachno / SGM-V2.01 / FluidR3 HQ)：
# npm run setup:soundfont:full

# 3. 開發模式（同時啟動後端 3000 與前端 5173）
npm run dev

# 或建置並以單一埠號生產模式啟動（預設 http://localhost:3000）
npm run build
npm start
```

> **Web MIDI 權限提示**：現代瀏覽器僅在 `https://` 或 `http://localhost` 環境下開放 Web MIDI API。部署至公開主機時，請搭配反向代理（如 Nginx / Caddy / Cloudflare）啟用 HTTPS。

---

## Docker 部署（含內建 Audiveris PDF OMR）

```bash
docker compose up -d --build
```

- Docker 映像基於 `node:22-bookworm-slim`，直接內建 OpenJDK 21 + **Audiveris**（五線譜）與輕量 Python 3 虛擬環境（`PyMuPDF` + `opencv-python-headless` + `numpy`，簡譜 PDF／圖片離線辨識），開箱即支援五線譜與簡譜辨識（建議容器記憶體 ≥ 1.5GB）。
- 可透過環境變數調整 `OMR_ENABLED`、`JIANPU_OMR_ENABLED`、`OMR_TIMEOUT_MS`、`OMR_MAX_PAGES`、`OMR_CONCURRENCY`、`OMR_PREVIEW_MAX_PER_SCORE_MB`、`OMR_PREVIEW_MAX_TOTAL_MB`。
- 可透過建置參數 `SOUNDFONT_PACK`（`lite` / `core` / `full`）與執行環境變數 `SOUNDFONT_ON_DEMAND`（`true` / `false`）控制預載與按需下載策略。
- 放入 `./soundfonts/` 掛載目錄的任何 `.sf2` / `.sf3` 檔案會自動偵測並出現在音色庫清單中（若放入 `default.sf2` 亦可相容覆蓋）。

> **本機開發 PDF／簡譜 OMR 提示**：本機執行 `npm run dev` 時，若已安裝 Audiveris 可設定 `AUDIVERIS_CMD=/path/to/Audiveris` 啟用五線譜 PDF 辨識；若本機 Python 安裝 `pip install pymupdf opencv-python-headless numpy`（或設定 `JIANPU_PYTHON_CMD`）即可啟用離線簡譜 PDF／圖片辨識；未安裝時 `.mid` / `.midi` / `.musicxml` / `.mxl` 與**純文字簡譜匯入**仍可 100% 正常使用。

---

## Calagopus / Pterodactyl 面板部署

本專案已附上開箱即用的 Egg 設定檔：`deploy/calagopus-egg-muse-sync.json`。

1. 登入 **Calagopus** 管理面板，前往 **Eggs / Nests** 選擇 **Import Egg**。
2. 匯入 `deploy/calagopus-egg-muse-sync.json`。
3. 建立伺服器時可依需求調整環境變數：
   - `GIT_REPO`：預設為 `https://github.com/lingyu-ily/muse-sync.git`
   - `GIT_BRANCH`：預設 `main`
   - `AUTO_UPDATE`：設為 `1` 可在每次開服自動更新並重建
   - `MAX_ROOMS`：最大房間數（預設 `100`）
   - `DEFAULT_MAX_PLAYERS`：房間預設人數上限（預設 `8`）
   - `SOUNDFONT_PACK`：預載套件層級（`core` / `lite` / `full`，預設 `core`）
   - `SOUNDFONT_ON_DEMAND`：是否允許旗艦大檔由伺服器按需下載快取（預設 `true`）
   - `SOUNDFONT_URL`：（選填）自訂預設 `.sf2` / `.sf3` 下載連結
   - `OMR_ENABLED` / `OMR_MAX_PAGES` / `OMR_TIMEOUT_MS` / `OMR_CONCURRENCY`：PDF 辨識設定（需將伺服器 Docker Image 切換為 `Node.js 22 + PDF OMR (Audiveris)`，即 `deploy/Dockerfile.calagopus-omr` 所建置的 `ghcr.io/lingyu-ily/muse-sync-yolk:nodejs22-omr`，並建議分配 ≥ 1.5GB–2GB RAM）
4. 啟動伺服器後，程式會自動監聽面板分配的 `SERVER_PORT`，在日誌出現 `Muse-Sync server listening` 即完成開服。

---

## 測試

```bash
npm test
```
