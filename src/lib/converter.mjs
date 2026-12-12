import { transcribeAudio, rewriteForElder } from './openai.mjs';
import { resolveAudio } from './tts.mjs';

export async function convertSpeech(audio, context) {
  const transcript = await transcribeAudio(audio, context.config);
  if (!transcript) throw new Error('聽不到清楚的說話內容，請靠近一點再試一次');
  return convertTranscript(transcript, context);
}

export async function convertTranscript(transcript, context) {
  const rewrite = await rewriteForElder(transcript, context.phrases, context.config);
  if (!rewrite.taigiText) throw new Error('無法產生台語句子，請再說一次');
  const audioResult = await resolveAudio({ ...context, rewrite });
  return { transcript, ...rewrite, ...audioResult };
}
