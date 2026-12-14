import test from 'node:test';
import assert from 'node:assert/strict';
import { rewriteForElder } from '../src/lib/openai.mjs';

test('Grandma meal announcement stays an announcement without calling the model', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => {
    assert.fail('Exact meal announcements should bypass the language model');
  });
  for (const input of ['阿嬤吃飯了', '阿嬤，吃飯了。', '阿媽, 吃飯了！', '阿嬤，吃飯了喔', '阿嬤吃飯囉', '阿媽，食飯啦。']) {
    const result = await rewriteForElder(input, [], {});
    assert.equal(result.taigiText, '阿媽，食飯矣喔。');
    assert.equal(result.phraseId, null);
  }
  const grandpa = await rewriteForElder('阿公，吃飯了。', [], {});
  assert.equal(grandpa.taigiText, '阿公，食飯矣喔。');
  assert.equal(request.mock.callCount(), 0);
  await assert.rejects(rewriteForElder('阿嬤，吃飯了嗎？', [], {}), /OPENAI_API_KEY/);
  await assert.rejects(rewriteForElder('阿嬤，吃飯了？', [], {}), /OPENAI_API_KEY/);
});
