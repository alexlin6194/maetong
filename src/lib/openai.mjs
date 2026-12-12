function authHeaders(apiKey) {
  return { Authorization: `Bearer ${apiKey}` };
}

async function requireOk(response, label) {
  if (!response.ok) throw new Error(`${label} ${response.status}: ${await response.text()}`);
  return response;
}

function transcriptionFile(bytes, filename, contentType) {
  const hasId3Tag = bytes.length >= 10 && bytes.subarray(0, 3).toString('ascii') === 'ID3';
  const hasMpegLayer3Frame = bytes.length >= 4 && bytes[0] === 0xff &&
    (bytes[1] & 0xe6) === 0xe2 && (bytes[1] & 0x18) !== 0x08 &&
    (bytes[2] & 0xf0) > 0 && (bytes[2] & 0xf0) < 0xf0 && (bytes[2] & 0x0c) !== 0x0c;
  if (hasId3Tag || hasMpegLayer3Frame) return { filename: 'speech.mp3', contentType: 'audio/mpeg' };
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { filename: 'speech.m4a', contentType: 'audio/mp4' };
  }
  return { filename: filename || 'speech.webm', contentType: contentType || 'audio/webm' };
}

export async function transcribeAudio({ bytes, filename, contentType }, config) {
  if (!config.openaiApiKey) throw new Error('尚未設定 OPENAI_API_KEY');
  const upload = transcriptionFile(bytes, filename, contentType);
  const form = new FormData();
  form.append('model', config.sttModel);
  form.append('file', new Blob([bytes], { type: upload.contentType }), upload.filename);
  form.append('response_format', 'json');
  async function recognize() {
    const response = await fetch(`${config.openaiBaseUrl}/v1/audio/transcriptions`, {
      method: 'POST', headers: authHeaders(config.openaiApiKey), body: form
    });
    const payload = await (await requireOk(response, 'STT')).json();
    return String(payload.text || '').trim();
  }

  const transcript = await recognize();
  if (!/\p{Script=Thai}/u.test(transcript)) return transcript;

  // Short Indonesian utterances may be misidentified as Thai.
  form.set('language', 'id');
  const retried = await recognize();
  return /\p{Script=Thai}/u.test(retried) ? '' : retried;
}

function buildSystemPrompt(phraseCatalog) {
  return `你是「台語嘛耶通」的長照溝通改寫員。你的任務不是逐字翻譯。

輸入可能是印尼文、越南文、英文、華語或混合語。先理解看護真正想表達的照護意圖，再轉寫成台灣 70 歲以上長輩容易聽懂、自然、親切、簡短的道地台語口語。

硬性規則：
1. 絕對不要逐字直譯，也不要保留外語語序。
2. 使用台灣長輩熟悉的台語漢字口語；以一句到兩句為主。
3. 語氣溫柔、尊重，不幼兒化、不命令、不責備。
4. 常見日語借詞只有在長輩自然會這樣講時才可使用，例如「便所」「食便當」；禁止刻意堆砌。
5. 不得自行更改藥名、劑量、時間、醫囑或症狀。資訊不清時要保留不確定性，safetyNote 說明需由照護者確認。
6. 若意圖等同句庫項目，phraseId 必須回傳該 ID；否則為 null。不可只看字面，要按語意判斷。
7. 只回傳 JSON，不要 Markdown。欄位固定為：taigiText、mandarinBackTranslation、phraseId、confidence、safetyNote。
8. 保留原句的稱呼、動詞、時態和問句意圖。只有原句明確有「阿嬤／Nek／Nenek」稱呼時，才用「阿媽」。單獨的 Eh／欸 是語助詞，不能當成親屬稱呼。不能把「做」補成「看」「吃」等具體動作，也不能把將要做的事改成正在做的事。
9. 華語回譯忠實呈現原意。原句辨識不清、疑似亂碼，或語意不足時，taigiText 留空、phraseId 為 null，不要猜照護場景。

意圖校對例：
「阿嬤，你要做什麼？」或「Nek, mau ngapain?」→「阿媽，你欲做啥物？」
「Eh, mau ngapain?」→「你欲做啥物？」（原句沒有長輩稱呼）
「阿嬤，你正在做什麼？」或「Nenek, apa yang sedang kau lakukan?」→「阿媽，你咧做啥物？」
「阿嬤，你在看什麼？」→「阿媽，你咧看啥物？」

高頻真人句庫（ID｜華語意圖｜台語成句）：
${phraseCatalog}`;
}

export async function rewriteForElder(transcript, phrases, config) {
  if (/^阿[嬤媽]\s*[,，、]?\s*吃飯了[。！!\s]*$/u.test(transcript.trim())) {
    return {
      taigiText: '阿媽，食飯矣喔。',
      mandarinBackTranslation: '阿嬤，吃飯了。',
      phraseId: null,
      confidence: 1,
      safetyNote: ''
    };
  }
  if (!config.openaiApiKey) throw new Error('尚未設定 OPENAI_API_KEY');
  const catalog = phrases.map(p => `${p.id}｜${p.labelZh}｜${p.taigiText}`).join('\n');
  const response = await fetch(`${config.openaiBaseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { ...authHeaders(config.openaiApiKey), 'content-type': 'application/json' },
    body: JSON.stringify({
      model: config.llmModel,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: buildSystemPrompt(catalog) },
        { role: 'user', content: `看護說：${transcript}` }
      ]
    })
  });
  const payload = await (await requireOk(response, 'LLM')).json();
  const content = payload.choices?.[0]?.message?.content;
  const result = JSON.parse(content || '{}');
  return {
    taigiText: String(result.taigiText || '').trim(),
    mandarinBackTranslation: String(result.mandarinBackTranslation || '').trim(),
    phraseId: result.phraseId ? String(result.phraseId) : null,
    confidence: Math.max(0, Math.min(1, Number(result.confidence || 0))),
    safetyNote: String(result.safetyNote || '').trim()
  };
}
