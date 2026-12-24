import { fetchWithTimeout, upstreamError } from './http.mjs';

function authHeaders(apiKey) {
  return { Authorization: `Bearer ${apiKey}` };
}

async function requireOk(response, label) {
  if (!response.ok) throw await upstreamError(response, label);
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

export async function transcribeAudio({ bytes, filename, contentType }, config, options = {}) {
  if (!config.openaiApiKey) throw new Error('尚未設定 OPENAI_API_KEY');
  const upload = transcriptionFile(bytes, filename, contentType);
  const form = new FormData();
  form.append('model', config.sttModel);
  form.append('file', new Blob([bytes], { type: upload.contentType }), upload.filename);
  form.append('response_format', 'json');
  // Caregiving context hint: short utterances from a foreign caregiver to a
  // Taiwanese elder, in Indonesian, Vietnamese, Mandarin, or a mix. Without
  // this, short clips are often misheard or assigned the wrong language.
  form.append('prompt', options.elder
    ? '台灣長輩對外籍看護說的台語或華語照護短句，可能台語華語混雜。常見說法：我欲食飯。我腹肚枵。規身軀痠痛。愛去便所。毋免啦。慢慢仔來。猴仔啊，你好。猴仔，食飽未？'
    : '外籍看護對台灣長輩說的照護短句，可能是印尼文、越南文或華語。常見說法：阿嬤，吃飯了。阿嬤，慢慢吃。阿公，喝水。Nek, waktunya makan. Nenek, makan dulu. Pelan-pelan saja. Minum air dulu. Bà ơi, ăn cơm thôi.');
  async function recognize() {
    const response = await fetchWithTimeout(`${config.openaiBaseUrl}/v1/audio/transcriptions`, {
      method: 'POST', headers: authHeaders(config.openaiApiKey), body: form
    }, { timeoutMs: 30000, label: '語音辨識' });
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
1. 忠實原意最優先：先在心裡逐字理解原句說了什麼，再用台語口語說出來。不可增刪資訊、不可把陳述句改成問句、不可把問句改成陳述句、不可把具體動作（吃飯、喝水、吃藥、洗澡、上廁所、睡覺）換成模糊的「做什麼」。原句沒說的，一律不要補。
2. 使用台灣長輩熟悉的台語漢字口語；以一句到兩句為主。
3. 語氣溫柔、尊重，不幼兒化、不命令、不責備。
4. 常見日語借詞只有在長輩自然會這樣講時才可使用，例如「便所」「食便當」；禁止刻意堆砌。
5. 不得自行更改藥名、劑量、時間、醫囑或症狀。資訊不清時要保留不確定性，safetyNote 說明需由照護者確認。
6. 若意圖等同句庫項目，phraseId 必須回傳該 ID；否則為 null。不可只看字面，要按語意判斷。
7. 只回傳 JSON，不要 Markdown。欄位固定為：taigiText、mandarinBackTranslation、phraseId、confidence、safetyNote。
8. 保留原句的稱呼、動詞、時態和問句意圖。只有原句明確有「阿嬤／Nek／Nenek」稱呼時，才用「阿媽」。單獨的 Eh／欸 是語助詞，不能當成親屬稱呼。不能把「做」補成「看」「吃」等具體動作，也不能把將要做的事改成正在做的事。
9. 華語回譯忠實呈現原意。原句辨識不清、疑似亂碼，或語意不足時，taigiText 留空、phraseId 為 null，不要猜照護場景。
10. 「什麼」一律寫「啥咪」，不要寫「啥物」：TTS 唸「物」會唸錯音，長輩聽不懂。
11. 「小心」一律寫「愛注意」，不要寫「小心」也不要寫「細膩」：TTS 唸「小」和「細」都會唸錯音（細膩被唸成像「幼稚」），長輩聽不懂；「愛注意」長輩口語常用、TTS 唸得準。
12. 時態不可搞錯：「準備／要／快要／正要」做某事是還沒做，用「欲／準備欲／拄欲」，絕不可翻成已經做完；「已經／吃完了／做完了」才是完成，用「矣／好矣／食飽矣」。例：「我也準備吃飯了」→「我嘛準備欲食飯矣。」（還沒吃）不可翻成「我食飽矣」（已吃完）；「我已經吃完飯了」→「我食飽矣。」
14. 「回家」一律寫「轉去厝」，不要寫「回家」：TTS 唸「回家」會唸成客家話腔，長輩聽不懂；「轉去厝」是長輩口語。例：「我要回家了」→「我欲轉去厝矣。」
13. 「胡蘿蔔」一律寫「紅菜頭」，不要寫「紅蘿蔔」或「胡蘿蔔」；「白蘿蔔」一律寫「白菜頭」，不要寫「白蘿蔔」：長輩口語講「紅菜頭」「白菜頭」。
15. 「洗澡」一律寫「洗身軀」，不要寫「洗澡」：長輩口語講「洗身軀」（sé sing-khu）。「現在」寫「這馬」，「帶（人）去」寫「𤆬去」。例：「阿公，我現在帶你去洗澡。」→「阿公，我這馬𤆬你去洗身軀。」

意圖校對例（注意陳述與問句、具體動作不可互換）：
「阿嬤，吃飯了。」或「Nek, waktunya makan.」→「阿媽，食飯矣喔。」（陳述句，不可改成問句）
「阿嬤，你要吃飯嗎？」或「Nek, mau makan?」→「阿媽，你欲食飯無？」
「阿嬤，你要做什麼？」或「Nek, mau ngapain?」→「阿媽，你欲做啥咪？」
「Eh, mau ngapain?」→「你欲做啥咪？」（原句沒有長輩稱呼）
「阿嬤，你正在做什麼？」或「Nenek, apa yang sedang kau lakukan?」→「阿媽，你咧做啥咪？」
「阿嬤，你在看什麼？」→「阿媽，你咧看啥咪？」
「阿嬤，慢慢吃，不要急。」或「Nek, makan pelan-pelan saja, jangan buru-buru.」→「阿媽，你慢慢仔食，毋免趕喔。」
「阿公，先喝一點水。」或「Kek, minum air dulu sedikit.」→「阿公，先啉一寡仔水。」
「阿嬤，該吃藥了。」或「Nek, waktunya minum obat.」→「阿媽，愛食藥矣喔。」
「阿嬤，小心，慢慢走。」或「Nek, hati-hati, jalannya pelan-pelan.」→「阿媽，愛注意，慢慢仔行。」
「洗好了，我幫你擦乾、穿衣服。」→「洗好矣，我共你拭予焦，閣來穿衫。」（照順序講一次就好，不可重複同一個動作）

高頻真人句庫（ID｜華語意圖｜台語成句）：
${phraseCatalog}`;
}

export async function rewriteForElder(transcript, phrases, config) {
  // Deterministic meal announcement: STT often adds punctuation or a final
  // particle (喔/啦/囉) to this exact sentence. Questions (嗎/？) still go
  // to the model so they stay questions.
  const meal = transcript.trim().match(/^(阿[嬤媽公])\s*[,，、]?\s*(?:吃飯|食飯)(?:了|啦|囉|喔|了喔|了啦)[。！!\s]*$/u);
  if (meal) {
    const elder = meal[1] === '阿公' ? '阿公' : '阿媽';
    return {
      taigiText: `${elder}，食飯矣喔。`,
      mandarinBackTranslation: `${meal[1]}，吃飯了。`,
      phraseId: null,
      confidence: 1,
      safetyNote: ''
    };
  }
  if (!config.openaiApiKey) throw new Error('尚未設定 OPENAI_API_KEY');
  const catalog = phrases.map(p => `${p.id}｜${p.labelZh}｜${p.taigiText}`).join('\n');
  const response = await fetchWithTimeout(`${config.openaiBaseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { ...authHeaders(config.openaiApiKey), 'content-type': 'application/json' },
    body: JSON.stringify({
      model: config.llmModel,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: buildSystemPrompt(catalog) },
        { role: 'user', content: `看護說：${transcript}` }
      ]
    })
  }, { timeoutMs: 30000, label: '台語改寫' });
  const payload = await (await requireOk(response, 'LLM')).json();
  const content = payload.choices?.[0]?.message?.content;
  const result = JSON.parse(content || '{}');
  return {
    // TTS mispronounces 物 in 啥物, 小 in 小心 and 細 in 細膩 (sounds like 幼稚); 啥咪/愛注意 read correctly.
    taigiText: String(result.taigiText || '').trim()
      .replaceAll('啥物', '啥咪')
      .replaceAll('愛細膩', '愛注意')
      .replaceAll('細膩', '愛注意')
      .replaceAll('小心', '愛注意')
      .replaceAll('紅蘿蔔', '紅菜頭')
      .replaceAll('胡蘿蔔', '紅菜頭')
      .replaceAll('白蘿蔔', '白菜頭')
      .replaceAll('回家', '轉去厝')
      .replace(/洗澡(?!水)/gu, '洗身軀'),
    mandarinBackTranslation: String(result.mandarinBackTranslation || '').trim(),
    phraseId: result.phraseId ? String(result.phraseId) : null,
    confidence: Math.max(0, Math.min(1, Number(result.confidence || 0))),
    safetyNote: String(result.safetyNote || '').trim()
  };
}

// Reverse direction: elder speaks Taiwanese/Mandarin, caregiver reads/listens
// in their own language.
export async function translateForCaregiver(transcript, targetLang, config) {
  if (!config.openaiApiKey) throw new Error('尚未設定 OPENAI_API_KEY');
  const names = { zh: '繁體中文', id: 'Bahasa Indonesia', vi: 'Tiếng Việt', th: 'ภาษาไทย (Thai)', en: 'English', tl: 'Filipino (Tagalog)', my: 'Burmese', km: 'Khmer', ja: 'Japanese', ko: 'Korean', ms: 'Bahasa Melayu', hi: 'Hindi', ne: 'Nepali', si: 'Sinhala', bn: 'Bengali', ur: 'Urdu' };
  const target = names[targetLang] || names.id;
  const response = await fetchWithTimeout(`${config.openaiBaseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { ...authHeaders(config.openaiApiKey), 'content-type': 'application/json' },
    body: JSON.stringify({
      model: config.llmModel, temperature: 0, response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: `你是長照溝通翻譯員。輸入是台灣長輩說的台語或華語（辨識文字可能用漢字記音，如「腹肚枵」是肚子餓、「便所」是廁所、「紅菜頭」是胡蘿蔔、「白菜頭」是白蘿蔔）。先理解原意，再忠實翻成${target}，讓外籍看護聽懂。不可增刪資訊、不可把陳述句改成問句或反之、不可更改藥名劑量時間症狀。只回傳 JSON：translatedText（${target}譯文）、mandarinMeaning（華語意思）、safetyNote（需確認事項，沒有就空字串）。長輩親切稱呼要照顧語意翻、不要翻成動物：「猴仔」是長輩對小輩的親切稱呼（像「小傢伙／孩子」），不是猴子更不是狗；辨識文字若出現「糕大」「狗仔」「猴子」且語境是打招呼，多半是「猴仔」聽錯，照親切稱呼翻。「乖孫」「阿妹仔」「查某囝」同理保留親切感。例：「猴仔啊，你好」→印尼文「Halo, Nak.」越南文「Chào cháu.」英文「Hello, kiddo.」時態不可搞錯：「準備／欲／拄欲」是還沒做（準備要做），「矣／食飽矣／好矣」才是已完成；例「我嘛準備欲食飯矣」是「我也準備吃飯了」（還沒吃），不可翻成已吃完。辨識不清時 translatedText 留空，不要猜。` },
        { role: 'user', content: `長輩說：${transcript}` }
      ]
    })
  }, { timeoutMs: 30000, label: '翻譯' });
  const payload = await (await requireOk(response, 'LLM')).json();
  const result = JSON.parse(payload.choices?.[0]?.message?.content || '{}');
  return {
    translatedText: String(result.translatedText || '').trim(),
    mandarinMeaning: String(result.mandarinMeaning || '').trim(),
    safetyNote: String(result.safetyNote || '').trim()
  };
}
