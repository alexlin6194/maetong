// 模型遷移對照工具（gpt-4o 2027-01-14 退役前用）。
//
// 用法：
//   OPENAI_API_KEY=... npm run eval:models -- --models gpt-4o,<候選模型>
//   npm run eval:models -- --dry-run        只列案例，不呼叫 API
//
// 每個模型跑 config/model-eval-cases.json 全部案例，做
// mustInclude / mustNotInclude 子字串檢查並印出實際輸出，
// 供人工判斷台語用詞、時態、稱呼是否正確。不改預設模型、
// 不寫入任何資料；費用為每模型每案例一次 LLM 呼叫。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, getConfig } from '../src/lib/env.mjs';
import { rewriteForElder, translateForCaregiver } from '../src/lib/openai.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(rootDir, '.env'));
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const modelsArg = args.find(a => a.startsWith('--models='))?.slice('--models='.length)
  || (args.includes('--models') ? args[args.indexOf('--models') + 1] : '');
const base = getConfig();
const models = (modelsArg || base.llmModel).split(',').map(s => s.trim()).filter(Boolean);
const { cases } = JSON.parse(fs.readFileSync(path.join(rootDir, 'config', 'model-eval-cases.json'), 'utf8'));
const phrases = JSON.parse(fs.readFileSync(path.join(rootDir, 'config', 'phrases.json'), 'utf8'));

if (dryRun) {
  console.log(`案例 ${cases.length} 條，模型：${models.join(', ')}`);
  for (const c of cases) console.log(`- ${c.id} [${c.direction}${c.lang ? '/' + c.lang : ''}] ${c.input}`);
  process.exit(0);
}
if (!base.openaiApiKey) {
  console.error('尚未設定 OPENAI_API_KEY（環境變數或 .env），無法實跑；可用 --dry-run 列案例。');
  process.exit(1);
}

let failures = 0;
for (const model of models) {
  const config = { ...base, llmModel: model };
  let passed = 0;
  console.log(`\n=== ${model} ===`);
  for (const c of cases) {
    try {
      const result = c.direction === 'reverse'
        ? await translateForCaregiver(c.input, c.lang || 'id', config)
        : await rewriteForElder(c.input, phrases, config);
      const text = result.taigiText || result.translatedText || '';
      const missing = (c.mustInclude || []).filter(s => !text.includes(s));
      const banned = (c.mustNotInclude || []).filter(s => text.includes(s));
      const ok = !missing.length && !banned.length;
      if (ok) passed++; else failures++;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${c.id}: ${text}`
        + (missing.length ? `（缺：${missing.join('、')}）` : '')
        + (banned.length ? `（不應出現：${banned.join('、')}）` : ''));
    } catch (error) {
      failures++;
      console.log(`FAIL ${c.id}: 呼叫失敗 ${error.message}`);
    }
  }
  console.log(`--- ${model}: ${passed}/${cases.length} 通過`);
}
process.exit(failures ? 1 : 0);
