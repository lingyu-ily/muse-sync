# Muse-Sync — FFXIV 多人即時合奏網站

專為 FFXIV 演奏玩家打造的多人即時線上合奏廳，採用艾奧傑亞暗色奇幻介面，單一埠號即可獨立自架或部署至 Calagopus / Docker。

## 核心功能

- **完整 28 種 FFXIV 演奏樂器**（繁中／英文雙語）：彈撥與鍵盤（4）、木管（5）、打擊樂（5）、銅管（5）、弓弦（4）、電吉他（5，含 Power Chords 自動五和弦展開）。
- **SoundFont2 (`.sf2`) 發聲引擎與備援合成器**：由 `spessasynth_lib` AudioWorklet 驅動伺服器本地託管的開源 `TimGM6mb.sf2`；支援使用者匯入客製 `.sf2` / `.sf3` 音色包（儲存於瀏覽器 IndexedDB），並內建 Web Audio 備援合成器。
- **多元演奏輸入與可開關力度支援**：
  - **Web MIDI API**：裝置選擇、熱插拔偵測、頻道篩選、延音踏板 (CC64)、滑音輪 (Pitch Bend)、**可開關動態力度感應**（支援輕柔／線性／沉穩曲線，關閉時可自訂固定力度值 1–127）。
  - **FFXIV 原版 3 八度限制開關 (C3–C6)**：預設開放完整 88 鍵 MIDI 音域，可一鍵切換為 FFXIV 原版音域。
  - **電腦鍵盤與虛擬鋼琴**：支援「標準鋼琴鍵位」與「FFXIV 演奏鍵位」切換，以及底部可收合互動式 61/88 鍵虛擬鋼琴。
- **房間機制與 FFXIV 風格合奏同步**：
  - 免註冊訪客暱稱制，支援公開房間大廳、房間代碼與邀請連結直連、私密密碼房、人數上限（2–16，預設 8）、房主管理（鎖房、踢人、轉移房主）與演奏者／聽眾切換。
  - **合奏準備確認 (Ready Check)**、**倒數預備拍 (Count-in)**、**伺服器校時共用節拍器**、以及各成員延遲 (ms) 顯示。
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

# 2. 下載預設開源 SoundFont (TimGM6mb.sf2) 至 server/public/soundfonts/default.sf2
npm run setup:soundfont

# 3. 開發模式（同時啟動後端 3000 與前端 5173）
npm run dev

# 或建置並以單一埠號生產模式啟動（預設 http://localhost:3000）
npm run build
npm start
```

> **Web MIDI 權限提示**：現代瀏覽器僅在 `https://` 或 `http://localhost` 環境下開放 Web MIDI API。部署至公開主機時，請搭配反向代理（如 Nginx / Caddy / Cloudflare）啟用 HTTPS。

---

## Docker 部署

```bash
docker compose up -d --build
```

若想替換伺服器預設音色包，將你的 `.sf2` 命名為 `default.sf2` 放入 `./soundfonts/` 掛載目錄即可。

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
   - `SOUNDFONT_URL`：（選填）自訂預設 `.sf2` 下載連結
4. 啟動伺服器後，程式會自動監聽面板分配的 `SERVER_PORT`，在日誌出現 `Muse-Sync server listening` 即完成開服。

---

## 測試

```bash
npm test
```
