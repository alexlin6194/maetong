# 模型遷移（gpt-4o 2027-01-14 退役）

現況：`LLM_MODEL` 預設 `gpt-4o`（正向台語改寫與反向翻譯共用），
STT 預設 `gpt-4o-mini-transcribe` 不在退役名單。**尚未換模型**，
先用對照工具驗證候選模型再切換。

## 步驟

1. 列案例（不花錢）：`npm run eval:models -- --dry-run`
2. 對照實跑（需 `OPENAI_API_KEY`，每模型 20 次 LLM 呼叫）：
   `npm run eval:models -- --models gpt-4o,<候選模型>`
3. 案例在 `config/model-eval-cases.json`：已知錯誤回歸
   （洗身軀、轉去厝、準備/食飽時態、猴仔稱呼、紅菜頭、愛注意）
   加照護常用句。子字串檢查通過後，仍要人工聽 TTS 發音、
   請 Lin 測 30 句照護常用語。
4. 候選模型全過且人工確認後，只改主機環境變數 `LLM_MODEL`
   並重啟，驗證 `/health` 與 `/api/config` 版本後再請 Lin 測；
   出問題把 `LLM_MODEL` 改回舊值重啟即可切回（退役日前）。
5. 退役日 2027-01-14 前完成切換；切換後更新 `.env.example`
   預設值與本文件。

## 注意

- prompt 硬規則與後處理替換（啥物→啥咪、回家→轉去厝等）
  綁在 `src/lib/openai.mjs`，換模型不需改程式，但新模型
  輸出習慣不同，必須跑完整案例。
- 不要只換環境變數就上線，也不要在未驗證前改程式預設值。
