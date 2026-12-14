import test from 'node:test';
import assert from 'node:assert/strict';
import { mp3DurationMs } from '../src/lib/mp3-duration.mjs';

test('mp3 duration is measured from frames, not assumed', () => {
  // MPEG-1 Layer III, 128 kbps, 44.1 kHz: frame = 417 bytes, 1152 samples.
  const frame = Buffer.alloc(417);
  frame[0] = 0xff; frame[1] = 0xfb; frame[2] = 0x90; frame[3] = 0x00;
  const oneSecond = Buffer.concat(Array.from({ length: 38 }, () => frame));
  const duration = mp3DurationMs(oneSecond);
  assert.ok(duration > 900 && duration < 1100, `expected ~1000ms, got ${duration}`);
  assert.equal(mp3DurationMs(Buffer.from('not audio')), null);
  assert.equal(mp3DurationMs(Buffer.alloc(0)), null);
});
