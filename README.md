# 台語嘛耶通

外籍看護用印尼文、越南文或其他熟悉語言說話，系統先做語音辨識，再由 LLM **理解照護意圖並改寫**成台灣長輩自然好懂的台語口語，最後優先播放真人高頻句錄音，未命中才使用台語 TTS。

這是可本機啟動的 LINE Bot + LIFF MVP，採 Node.js 內建 API，沒有 npm 套件依賴。

## 核心流程

```text
LIFF 錄音 / LINE 語音
        ↓
OpenAI-compatible STT
        ↓
嚴格 System Prompt：理解意圖 → 長輩台語口語 + 句庫 ID
        ↓
命中 100 句真人錄音？ ─ 是 → 播放真人 MP3
        │
        否
        ↓
台語 TTS（預設 0.82 倍語速、+4 dB）
```

## 本機啟動

需求：Node.js 20 以上。

1. 複製設定檔：`Copy-Item .env.example .env`
2. 填入 `.env` 的 `OPENAI_API_KEY`、LINE 與 TTS 設定。
3. 啟動：`node src/server.mjs`
4. 瀏覽：`http://localhost:3000`
5. 健康檢查：`http://localhost:3000/health`

開發模式可用 `node --watch src/server.mjs`。測試指令為 `node --test`。

## LINE Developers 設定

1. 建立 Messaging API channel，取得 Channel secret 與 Channel access token。
2. 建立 LIFF app，Endpoint URL 設為公開的 HTTPS 網址。
3. `.env` 填入 `LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`LIFF_ID`；官方帳號 ID 已預設為 `LINE_OFFICIAL_ACCOUNT_ID=@maetong`。
4. Webhook URL 設為 `https://你的網域/webhook`。
5. `PUBLIC_BASE_URL` 必須是相同的公開 HTTPS 網址，LINE 才能抓取生成的 MP3。

本機開發時可用 Cloudflare Tunnel、ngrok 或同類 HTTPS tunnel；請勿將管理介面或 `.env` 暴露出去。

## TTS Provider

預設 `TTS_PROVIDER=seal`，走 OpenAI-compatible `/audio/speech`。可由以下設定切換：

- `seal`：台灣腔／台語模型服務，設定 `TTS_BASE_URL`、`TTS_API_KEY`、`TTS_VOICE`。
- `voai`：設定 `VOAI_ENDPOINT`、`VOAI_API_KEY`，請依帳戶可用 voice 調整 request 欄位。
- `custom`：任一 OpenAI-compatible speech endpoint，設定 `CUSTOM_TTS_ENDPOINT`。

各家語音、授權與 API 欄位會更新；正式選型前建議用同一批長照句子做盲測，評分發音、親切感、延遲與價格。語速預設 `0.82`，即慢約 18%；音量增益預設 `+4 dB`。LIFF 端會套用播放速度與 Web Audio 增益，Provider 端是否原生支援速度依服務而定。

## 100 句真人錄音

句庫在 `config/phrases.json`，音檔規格在 `public/recordings/README.md`。只要把對應 MP3 放到 `public/recordings/`，LLM 回傳該 `phraseId` 時就會直接使用真人錄音；沒有檔案時自動退回 TTS。

正式錄音建議流程：

1. 台語顧問逐句校稿，決定腔口與慣用字。
2. 找同一位台語母語長輩／阿姨，在安靜空間一次錄完。
3. 統一音量、去除過長靜音，但保留自然呼吸。
4. 讓 5–10 位 70 歲以上長輩試聽後再定稿。
5. 取得商業使用、重製、公開傳輸與衍生處理的書面授權。

## 安全與隱私

- System Prompt 禁止模型自行更改藥名、劑量、時間、醫囑或症狀。
- 本工具只是照護溝通輔助，不能取代專業醫療判斷。
- 生產環境應補上資料保留期限、同意告知、傳輸／儲存加密、稽核紀錄與刪除機制。
- `data/generated` 的 TTS 音檔目前會保留；正式部署應加入自動到期刪除或物件儲存生命週期。
- 未命中句庫的台語仍由模型生成，上線前應安排母語人士抽驗與回報機制。

## 專案結構

```text
config/phrases.json        100 句高頻照護句庫
public/                    LIFF 手機網頁與真人錄音
src/lib/openai.mjs         STT 與台語語意轉寫 Prompt
src/lib/tts.mjs            真人錄音優先與 TTS providers
src/lib/line.mjs           LINE 簽章、取音檔與回覆
src/server.mjs             HTTP、LIFF API 與 webhook
test/                      零依賴測試
```
