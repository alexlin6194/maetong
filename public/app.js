const appBase = new URL('.', document.currentScript.src);
const elements = {
  recordButton: document.querySelector('#recordButton'), recordLabel: document.querySelector('#recordLabel'),
  status: document.querySelector('#status'), result: document.querySelector('#result'),
  taigiText: document.querySelector('#taigiText'), transcript: document.querySelector('#transcript'),
  backTranslation: document.querySelector('#backTranslation'), audioSource: document.querySelector('#audioSource'),
  safetyNote: document.querySelector('#safetyNote'), audio: document.querySelector('#audio'),
  playButton: document.querySelector('#playButton'), againButton: document.querySelector('#againButton')
};

let recorder;
let chunks = [];
let appConfig = { playbackRate: 0.82, volumeGainDb: 4 };
let audioContext;
let audioSourceNode;
let gainNode;

async function initialize() {
  appConfig = await fetch(new URL('api/config', appBase)).then(r => r.json()).catch(() => appConfig);
  if (appConfig.lineOfficialAccountId) {
    const accountId = appConfig.lineOfficialAccountId.startsWith('@') ? appConfig.lineOfficialAccountId : `@${appConfig.lineOfficialAccountId}`;
    const accountLink = document.querySelector('#lineOfficialAccount');
    accountLink.textContent = `LINE 官方帳號 ${accountId}`;
    accountLink.href = `https://line.me/R/ti/p/${encodeURIComponent(accountId)}`;
  }
  if (appConfig.liffId && window.liff) {
    await window.liff.init({ liffId: appConfig.liffId }).catch(console.warn);
  }
}

function setRecording(active) {
  elements.recordButton.classList.toggle('recording', active);
  elements.recordButton.setAttribute('aria-pressed', String(active));
  elements.recordLabel.textContent = active ? '說完請再按一次' : '開始說話';
  elements.status.textContent = active ? '正在聽你說話…' : '按住下面按鈕開始說話';
}

async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const preferredType = ['audio/webm;codecs=opus', 'audio/mp4'].find(MediaRecorder.isTypeSupported) || '';
  recorder = new MediaRecorder(stream, preferredType ? { mimeType: preferredType } : undefined);
  chunks = [];
  recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
  recorder.onstop = () => {
    stream.getTracks().forEach(track => track.stop());
    uploadRecording(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
  };
  recorder.start();
  setRecording(true);
}

function stopRecording() {
  if (recorder?.state === 'recording') recorder.stop();
  setRecording(false);
  elements.status.textContent = '正在聽懂意思、轉成台語…';
  elements.recordButton.disabled = true;
}

async function uploadRecording(blob) {
  try {
    const form = new FormData();
    form.append('audio', blob, blob.type.includes('mp4') ? 'speech.m4a' : 'speech.webm');
    const response = await fetch(new URL('api/convert', appBase), { method: 'POST', body: form });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || '轉換失敗');
    showResult(payload);
  } catch (error) {
    elements.status.textContent = `沒成功：${error.message}`;
  } finally {
    elements.recordButton.disabled = false;
  }
}

function showResult(payload) {
  elements.taigiText.textContent = payload.taigiText;
  elements.transcript.textContent = payload.transcript;
  elements.backTranslation.textContent = payload.mandarinBackTranslation;
  elements.audioSource.textContent = payload.source === 'human' ? '真人錄音' : '台語語音合成';
  elements.safetyNote.textContent = payload.safetyNote ? `請注意：${payload.safetyNote}` : '';
  elements.safetyNote.hidden = !payload.safetyNote;
  elements.audio.src = payload.audioUrl;
  elements.audio.playbackRate = Number(payload.playbackRate || appConfig.playbackRate || 0.82);
  elements.result.hidden = false;
  elements.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
  elements.status.textContent = '完成，可以播放給長輩聽';
}

async function playLouder() {
  if (!audioContext) {
    audioContext = new AudioContext();
    audioSourceNode = audioContext.createMediaElementSource(elements.audio);
    gainNode = audioContext.createGain();
    gainNode.gain.value = Math.pow(10, Number(appConfig.volumeGainDb || 4) / 20);
    audioSourceNode.connect(gainNode).connect(audioContext.destination);
  }
  await audioContext.resume();
  elements.audio.currentTime = 0;
  await elements.audio.play();
}

elements.recordButton.addEventListener('click', async () => {
  try { recorder?.state === 'recording' ? stopRecording() : await startRecording(); }
  catch (error) { elements.status.textContent = `無法錄音：${error.message}`; }
});
elements.playButton.addEventListener('click', () => playLouder().catch(error => { elements.status.textContent = `無法播放：${error.message}`; }));
elements.againButton.addEventListener('click', () => { elements.result.hidden = true; elements.status.textContent = '按住下面按鈕開始說話'; elements.recordButton.focus(); });

initialize();
