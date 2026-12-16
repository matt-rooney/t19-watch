/* Runs the browser journeys T19 hands out (plain-HTTP ones run on T19
   itself) and reports each result. Secrets named in the steps come from
   this repo's Actions secrets. A browser is installed only when a journey
   is due. This repo is public: the log names journeys by id, never by site. */
import { execSync } from 'node:child_process';
import { runBrowser, runHttp } from './journey-run.mjs';
const T19 = process.env.T19_URL || 'https://www.t19digital.co.uk';
const KEY = process.env.T19_WATCH_KEY;
let secrets = {};
try { secrets = JSON.parse(process.env.SECRETS_JSON || '{}'); } catch (e) { secrets = {}; }
const call = async (path, opts = {}) => {
  const r = await fetch(T19 + path, { ...opts, headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', 'user-agent': 'T19Watch/1' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${path} answered ${r.status}`);
  return r.json();
};
const { journeys = [] } = await call('/api/ext?what=journeys');
const due = journeys.filter(j => j.due);
console.log(`${journeys.length} journeys, ${due.length} due`);
if (!due.length) process.exit(0);
let chromium = null;
if (due.some(j => j.kind !== 'http')) {
  execSync('npm install --no-audit --no-fund && npx playwright install --with-deps chromium', { stdio: 'inherit' });
  ({ chromium } = await import('playwright'));
}
const results = [];
let browser = null;
for (const jr of due) {
  let r;
  if (jr.kind === 'http') r = await runHttp(jr, { secrets });
  else {
    browser = browser || await chromium.launch();
    const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 T19Journey/1', viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    try { r = await runBrowser(jr, page, { secrets }); } finally { await ctx.close(); }
  }
  console.log(`${r.ok ? '✓' : '✗'} journey ${jr.id} (${r.ms} ms)${r.ok ? '' : ' — failed at step ' + r.step}`);
  results.push({ id: jr.id, ...r });
}
if (browser) await browser.close();
await call('/api/ext?what=journey-results', { method: 'POST', body: JSON.stringify({ results }) });
