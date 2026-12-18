/* The outside watcher. Runs on GitHub's machines every five minutes,
   well away from Vercel:

     1. asks T19 which sites to watch (proving itself with the token
        GitHub mints for this run: no secret is stored anywhere)
     2. fetches each site's small file (/robots.txt, or what T19 names),
        never a home page: a home page can ask the site's database, and
        asked every five minutes that database never sleeps (24 Nov 2026).
        A site without the file (404) is asked for its home page instead
     3. posts what it saw back to T19, which only pages you for "down"
        when the inside AND the outside agree
     4. checks the T19 monitor itself ran recently — if not, this run
        FAILS, and the workflow opens an issue to you on this repo:
        the monitor's own dead-man's switch, from a second direction.
   This repo is public, so the log says how many sites were up, never
   which: T19 holds the detail. */
const T19 = process.env.T19_URL || 'https://www.t19digital.co.uk';
const KEY = process.env.T19_WATCH_KEY;
const REGION = process.env.RUNNER_REGION || 'github-actions';
/* the Monitor checks every 15 minutes: two missed checks and a little room (lib/db-quiet.js STOPPED_MIN) */
const STALE_MIN = 35;

const j = async (path, opts = {}) => {
  const r = await fetch(T19 + path, { ...opts, headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', 'user-agent': 'T19Watch/1', ...(opts.headers || {}) }, signal: AbortSignal.timeout(20000) });
  const t = await r.text();
  let b = null; try { b = JSON.parse(t); } catch (e) { b = null; }
  if (!r.ok) throw new Error(`${path} answered ${r.status}: ${(b && b.error) || t.slice(0, 120)}`);
  return b;
};

const UA = 'T19Watch/1 (+https://t19digital.co.uk/status)';
const SMALL = /^\/(?!\/)[\w\-./]{0,80}$/;
async function get(host, path) {
  const r = await fetch('https://' + host + path, { redirect: 'follow', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15000) });
  try { await r.body?.cancel(); } catch (e) { /* closed */ }
  return r;
}
async function probe(host, path) {
  const t0 = Date.now();
  const small = typeof path === 'string' && SMALL.test(path) ? path : '/robots.txt';
  try {
    let r = await get(host, small);
    if (r.status === 404 && small !== '/') r = await get(host, '/');
    return { ok: r.status >= 200 && r.status < 400, status: r.status, ms: Date.now() - t0 };
  } catch (e) { return { ok: false, status: 0, ms: Date.now() - t0, error: e.name === 'TimeoutError' ? 'timeout' : (e.cause && e.cause.code) || e.message }; }
}

const problems = [];
if (!KEY) { console.error('No token: the workflow mints one from GitHub (permissions: id-token: write).'); process.exit(1); }

/* is the monitor itself alive? */
try {
  const c = await (await fetch(T19 + '/api/ext?what=clock', { signal: AbortSignal.timeout(20000) })).json();
  /* stoppedMs leaves out the Monitor's planned night pause; an older Monitor gives only lastTick */
  const age = Number.isFinite(c.stoppedMs) ? c.stoppedMs / 60000 : c.lastTick ? (Date.now() - c.lastTick) / 60000 : Infinity;
  console.log(`T19 monitor last ran ${age === Infinity ? 'never' : Math.round(age) + ' min ago'}`);
  if (age > STALE_MIN) problems.push(`The T19 monitor has not run for ${age === Infinity ? 'ever' : Math.round(age) + ' minutes'} — check Vercel → t19 → Cron Jobs and the function logs.`);
} catch (e) { problems.push('Could not reach the T19 monitor at all: ' + e.message); }

/* the sites */
let targets = [];
try { targets = (await j('/api/ext?what=targets')).targets || []; } catch (e) { problems.push('Could not get the list of sites: ' + e.message); }
const results = await Promise.all(targets.map(async t => ({ key: t.key, ...(await probe(t.host, t.path)) })));
console.log(`${results.filter(r => r.ok).length} of ${results.length} sites answered; the detail is on the T19 Monitor`);
if (results.length) {
  try { await j('/api/ext?what=probes', { method: 'POST', body: JSON.stringify({ region: REGION, results }) }); }
  catch (e) { problems.push('Could not report to T19: ' + e.message); }
}
if (problems.length) { for (const p of problems) console.error('✗ ' + p); process.exit(1); }
