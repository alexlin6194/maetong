// Estimate MP3 duration by scanning MPEG audio frames. LINE audio messages
// need a truthful duration: declaring 10000ms for a 2-second clip makes the
// LINE client loop the clip to fill the declared length, which sounds like
// an echo / endless repeat.
const BITRATES = {
  // MPEG-1 Layer III, kbps, index 1..14
  1: [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  // MPEG-2 / 2.5 Layer III, kbps, index 1..14
  2: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
};
const SAMPLE_RATES = {
  3: [44100, 48000, 32000], // MPEG-1
  2: [22050, 24000, 16000], // MPEG-2
  0: [11025, 12000, 8000] // MPEG-2.5
};

export function mp3DurationMs(bytes) {
  if (!bytes || bytes.length < 4) return null;
  let offset = 0;
  // Skip ID3v2 tag if present.
  if (bytes.length >= 10 && bytes.subarray(0, 3).toString('ascii') === 'ID3') {
    const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    offset = 10 + size;
  }
  let frames = 0;
  let totalSamples = 0;
  let sampleRate = 0;
  while (offset + 4 <= bytes.length) {
    const b0 = bytes[offset];
    const b1 = bytes[offset + 1];
    const b2 = bytes[offset + 2];
    if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) { offset += 1; continue; }
    const versionBits = (b1 >> 3) & 0x03;
    const layerBits = (b1 >> 1) & 0x03;
    if (versionBits === 1 || layerBits !== 1) { offset += 1; continue; } // Layer III only
    const bitrateIndex = (b2 >> 4) & 0x0f;
    const rateIndex = (b2 >> 2) & 0x03;
    const padding = (b2 >> 1) & 0x01;
    if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) { offset += 1; continue; }
    const isMpeg1 = versionBits === 3;
    const bitrate = BITRATES[isMpeg1 ? 1 : 2][bitrateIndex - 1] * 1000;
    sampleRate = SAMPLE_RATES[versionBits][rateIndex];
    const samplesPerFrame = isMpeg1 ? 1152 : 576;
    const frameLength = Math.floor((isMpeg1 ? 144 : 72) * bitrate / sampleRate) + padding;
    if (frameLength < 4) { offset += 1; continue; }
    frames += 1;
    totalSamples += samplesPerFrame;
    offset += frameLength;
  }
  if (!frames || !sampleRate) return null;
  return Math.round(totalSamples / sampleRate * 1000);
}
