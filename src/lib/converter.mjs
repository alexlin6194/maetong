import { transcribeAudio, rewriteForElder, translateForCaregiver } from './openai.mjs';
import { resolveAudio } from './tts.mjs';
import { userError } from './http.mjs';

export async function convertSpeech(audio, context) {
  const transcript = await transcribeAudio(audio, context.config);
  if (!transcript) throw userError('聽不到清楚的說話內容，請靠近一點再試一次');
  return convertTranscript(transcript, context);
}

export async function convertTranscript(transcript, context) {
  const rewrite = await rewriteForElder(transcript, context.phrases, context.config);
  if (!rewrite.taigiText) throw userError('無法產生台語句子，請再說一次');
  const audioResult = await resolveAudio({ ...context, rewrite });
  return { transcript, ...rewrite, ...audioResult };
}

export async function convertReverseSpeech(audio, targetLang, context) {
  const transcript = await transcribeAudio(audio, context.config, { elder: true });
  if (!transcript) throw userError('聽不到清楚的說話內容，請靠近一點再試一次');
  const result = await translateForCaregiver(transcript, targetLang, context.config);
  if (!result.translatedText) throw userError('無法翻譯，請再說一次');
  return { transcript, direction: 'reverse', targetLang, ...result };
}
