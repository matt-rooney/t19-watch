/* ═══════════════════════════════════════════════════════════
   User journeys — the steps a real person takes, checked on a clock.

   A journey is a list of steps. Two kinds:

     browser   a real Chromium: goto, fill, click, press, see, not-see,
               url, wait. For "can someone log in and reach the
               dashboard", "does the pricing page reach Stripe".
     http      plain requests with a cookie jar: request (method, url,
               json/form, expect status, expect text). For APIs and
               anything that needs no browser. Fast and cheap.

   Values can reference GitHub Actions secrets as {{secret:NAME}} so
   test-account passwords never live in the monitor, the database or
   this repo. A failing step reports its number and a plain reason.

   Shared by the watcher (this repo) and the T19 tests, so the admin's
   "check these steps" button and the real runner agree.
   ═══════════════════════════════════════════════════════════ */
export const BROWSER_DO = ['goto', 'fill', 'click', 'press', 'see', 'not-see', 'url', 'wait', 'select', 'check'];
export const HTTP_DO = ['request'];
export const MAX_STEPS = 25, MAX_WAIT = 10000;

/* A journey that runs once a day (every: 1440) is the daily live walk: due at 09:00 UK time (Europe/London, so it
   follows the clocks), once a day, on the first run of the watcher at or after nine. Any other journey is due
   every "every" minutes (less a minute and a half, so a watcher a little early is not a whole round late). */
export const DAILY = 1440, DAILY_HOUR = 9;
export function londonNine(nowMs) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(nowMs)).map(x => [x.type, x.value]));
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offset = wall - Math.floor(nowMs / 1000) * 1000;                       /* London ahead of UTC by this much */
  return Date.UTC(+p.year, +p.month - 1, +p.day, DAILY_HOUR) - offset;        /* today's 09:00 in London, as UTC */
}
export function isDue(j, nowMs = Date.now()) {
  const last = j && j.lastAt ? new Date(j.lastAt).getTime() : 0;
  if (Number(j && j.every) === DAILY) { const nine = londonNine(nowMs); return nowMs >= nine && last < nine; }
  return !last || nowMs - last >= (Number(j && j.every) * 60000 - 90000);
}

/* what each kind of step needs: the plain words when it is missing something (null when it is fine) */
const needs = (bad, n, d, what) => bad ? `${n}: ${d} needs ${what}` : null;
const STEP_RULES = {
  goto: (s, n) => needs(!s.url, n, 'goto', 'a url'),
  fill: (s, n) => needs(!s.sel || s.value == null, n, 'fill', 'sel and value'),
  select: (s, n) => needs(!s.sel || s.value == null, n, 'select', 'sel and value'),
  click: (s, n) => needs(!s.sel && !s.text, n, 'click', 'sel or text'),
  check: (s, n) => needs(!s.sel && !s.text, n, 'check', 'sel or text'),
  see: (s, n) => needs(!s.sel && !s.text, n, 'see', 'sel or text'),
  'not-see': (s, n) => needs(!s.sel && !s.text, n, 'not-see', 'sel or text'),
  url: (s, n) => needs(!s.has, n, 'url', '"has"'),
  press: (s, n) => needs(!s.key, n, 'press', 'a key'),
  wait: (s, n) => !(Number(s.ms) > 0 && Number(s.ms) <= MAX_WAIT) ? `${n}: wait needs ms between 1 and ${MAX_WAIT}` : null,
  request: (s, n) => needs(!s.url, n, 'request', 'a url')
};
const leavesSite = (s, j) => typeof s.url === 'string' && /^https?:\/\//i.test(s.url) && j.host && !new URL(s.url).hostname.endsWith(String(j.host).replace(/^www\./, ''));
/* the problems with one step, in the order they are told */
function stepProblems(s, i, j, allowed) {
  const n = `step ${i + 1}`;
  if (!s || typeof s !== 'object') return [`${n}: not an object`];
  if (!allowed.includes(s.do)) return [`${n}: "${s.do}" is not a ${j.kind} step (use ${allowed.join(', ')})`];
  return [STEP_RULES[s.do](s, n), leavesSite(s, j) ? `${n}: journeys stay on ${j.host} — use a path like /login` : null].filter(Boolean);
}
/* the same rules the admin enforces on save */
export function validate(j) {
  if (!j || typeof j !== 'object') return ['not a journey'];
  const errs = [];
  if (!['browser', 'http'].includes(j.kind)) errs.push('kind must be "browser" or "http"');
  if (!Array.isArray(j.steps) || !j.steps.length) errs.push('add at least one step');
  else if (j.steps.length > MAX_STEPS) errs.push(`at most ${MAX_STEPS} steps`);
  const allowed = j.kind === 'http' ? HTTP_DO : BROWSER_DO;
  (Array.isArray(j.steps) ? j.steps : []).forEach((s, i) => errs.push(...stepProblems(s, i, j, allowed)));
  return errs;
}

export const fill = (v, secrets = {}) => String(v == null ? '' : v).replace(/\{\{secret:([A-Z0-9_]+)\}\}/g, (m, k) => {
  if (secrets[k] == null) throw new Error(`secret ${k} is not set in the watcher repo (Settings → Secrets and variables → Actions)`);
  return secrets[k];
});
const abs = (host, u) => /^https?:\/\//i.test(u) ? u : 'https://' + host + (String(u).startsWith('/') ? u : '/' + u);
/* reasons never echo a secret back */
const safe = (msg, secrets) => { let m = String(msg || 'failed').split('\n')[0].slice(0, 300); for (const v of Object.values(secrets || {})) if (v && String(v).length > 3) m = m.split(String(v)).join('••••'); return m; };

/* A site whose canonical host is www redirects the apex there (or the
   other way round). That hop is the host's spelling, not the page's
   answer: follow it, and judge what the page itself says. Only between
   the two spellings of one host, over https, with the path and query
   unchanged — a redirect to /login or anywhere else is still the answer. */
const sameSite = (a, b) => a.replace(/^www\./, '') === b.replace(/^www\./, '');
export function canonicalHop(from, r) {
  if (!r || r.status < 300 || r.status >= 400) return null;
  let f, next;
  try { f = new URL(from); next = new URL(r.headers.get('location') || '', from); } catch (e) { return null; }
  return next.protocol === 'https:' && next.hostname !== f.hostname && sameSite(next.hostname, f.hostname) && next.pathname === f.pathname && next.search === f.search ? next.href : null;
}

/* A refusal that is not the page's own answer: the platform's firewall asking for a browser check, or the T19
   guard holding the caller's address. Neither says anything about the code, so whoever reads the result can tell
   "the site is broken" from "the checker was stopped at the door". */
export const WALL_SAYS = {
  vercel: "Vercel's security challenge answered, not the site",
  guard: "T19 protection was holding the checker's address, not the site"
};
export function wallOf(r, text = '') {
  if (!r || r.status < 400) return null;
  if (r.headers && r.headers.get && r.headers.get('x-vercel-mitigated')) return 'vercel';
  if ((r.status === 403 || r.status === 429) && /Access from your network is paused|Please open this site in a browser first|we need a quick check|unusual traffic from your network/i.test(String(text).slice(0, 4000))) return 'guard';
  return null;
}

/* ── http ──────────────────────────────────────────────── */
/* the headers and body one request step sends */
function requestOf(j, s, jar, secrets) {
  const headers = { 'user-agent': 'T19Journey/1', accept: 'application/json,text/html;q=0.9,*/*;q=0.8' };
  if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  for (const [k, v] of Object.entries(s.headers || {})) headers[k.toLowerCase()] = fill(v, secrets);
  let body;
  if (s.json !== undefined) { body = fill(JSON.stringify(s.json), secrets); headers['content-type'] = 'application/json'; }
  else if (s.form) { body = new URLSearchParams(Object.fromEntries(Object.entries(s.form).map(([k, v]) => [k, fill(v, secrets)]))).toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
  return { headers, body };
}
const setCookiesOf = r => typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : (r.headers.get('set-cookie') ? [r.headers.get('set-cookie')] : []);
function keepCookies(r, jar) {
  for (const c of setCookiesOf(r)) { const [kv] = c.split(';'); const eq = kv.indexOf('='); if (eq > 0) jar.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim()); }
}
/* the apex/www hop is the host's spelling, not the page's answer: follow it (twice at most) */
async function sendFollowing(send, url) {
  let r = await send(url);
  for (let hop = 0, next; hop < 2 && (next = canonicalHop(url, r)); hop++) {
    try { await r.body?.cancel(); } catch (e) { /* closed */ }
    url = next;
    r = await send(url);
  }
  return r;
}
/* a refusal that is not the page's own answer says so: Vercel's challenge (the Monitor comes back past it with
   the project's bypass) or the T19 guard holding the checker's address. Never a pass */
function statusFailure(s, r, text, step, t0) {
  const want = s.expect == null ? null : [].concat(s.expect).map(Number);
  if (want ? want.includes(r.status) : r.status < 400) return null;
  const w = wallOf(r, text);
  return { ok: false, step, ms: Date.now() - t0, error: `${s.method || 'GET'} ${s.url} answered ${r.status}${want ? ', expected ' + want.join(' or ') : ''}${w ? ' (' + WALL_SAYS[w] + ')' : ''}`, ...(w ? { wall: w } : {}), ...(w === 'vercel' ? { challenged: true } : {}) };
}
/* contains may list several answers; any one of them will do (a webhook that refuses an unsigned event, or says billing is not switched on yet) */
function containsFailure(s, text, secrets, step, t0) {
  const any = s.contains == null ? [] : [].concat(s.contains);
  if (!any.length || any.some(c => text.includes(fill(c, secrets)))) return null;
  return { ok: false, step, ms: Date.now() - t0, error: `${s.url}: the response did not contain "${any.join('" or "')}"` };
}
async function httpStep(j, s, i, { fetchFn, secrets, jar, t0 }) {
  const { headers, body } = requestOf(j, s, jar, secrets);
  const send = u => fetchFn(u, { method: (s.method || 'GET').toUpperCase(), headers, body, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  const r = await sendFollowing(send, abs(j.host, fill(s.url, secrets)));
  keepCookies(r, jar);
  const text = await r.text().catch(() => '');
  return statusFailure(s, r, text, i + 1, t0) || containsFailure(s, text, secrets, i + 1, t0);
}
export async function runHttp(j, { fetchFn = fetch, secrets = {} } = {}) {
  const t0 = Date.now();
  const jar = new Map();
  for (let i = 0; i < j.steps.length; i++) {
    const s = j.steps[i];
    try {
      const failed = await httpStep(j, s, i, { fetchFn, secrets, jar, t0 });
      if (failed) return failed;
    } catch (e) { return { ok: false, step: i + 1, ms: Date.now() - t0, error: safe(e.name === 'TimeoutError' ? `${s.url} took over 15 seconds` : e.message, secrets) }; }
  }
  return { ok: true, ms: Date.now() - t0 };
}

/* ── browser (Playwright page handed in) ───────────────── */
const pageTarget = (page, s) => s.sel ? page.locator(s.sel).first() : page.getByText(String(s.text), { exact: false }).first();
/* what each kind of step does on the page */
const BROWSER_STEPS = {
  goto: async (page, s, secrets) => { const r = await page.goto(abs(s.host, fill(s.url, secrets)), { waitUntil: 'domcontentloaded', timeout: 20000 }); if (r && r.status() >= 400) throw new Error(`${s.url} answered ${r.status()}`); },
  fill: (page, s, secrets) => page.locator(s.sel).first().fill(fill(s.value, secrets), { timeout: 10000 }),
  select: (page, s, secrets) => page.locator(s.sel).first().selectOption(fill(s.value, secrets), { timeout: 10000 }),
  click: (page, s) => pageTarget(page, s).click({ timeout: 10000 }),
  check: (page, s) => pageTarget(page, s).check({ timeout: 10000 }),
  press: (page, s) => page.keyboard.press(s.key),
  see: (page, s) => pageTarget(page, s).waitFor({ state: 'visible', timeout: Number(s.timeout) || 15000 }),
  'not-see': async (page, s) => { await page.waitForTimeout(500); if (await pageTarget(page, s).isVisible().catch(() => false)) throw new Error(`"${s.text || s.sel}" is on the page and should not be`); },
  url: (page, s) => page.waitForURL(u => String(u).includes(s.has), { timeout: 15000 }),
  wait: (page, s) => page.waitForTimeout(Math.min(MAX_WAIT, Number(s.ms)))
};
/* the plain words a failing step starts with */
const BROWSER_FAILS = {
  see: s => `could not see "${s.text || s.sel}"`,
  url: s => `never reached a URL containing "${s.has}"`,
  click: s => `could not click "${s.text || s.sel}"`,
  fill: s => `could not fill ${s.sel}`
};
const browserStep = (j, page, s, secrets) => {
  const run = Object.hasOwn(BROWSER_STEPS, s.do) ? BROWSER_STEPS[s.do] : null;
  return run && run(page, s.do === 'goto' ? { ...s, host: j.host } : s, secrets);
};
const browserWhy = (s, e, secrets) => {
  const what = Object.hasOwn(BROWSER_FAILS, s.do) ? BROWSER_FAILS[s.do](s) : '';
  return safe((what ? what + ' — ' : '') + e.message.replace(/=+ logs =+[\s\S]*/, ''), secrets);
};
export async function runBrowser(j, page, { secrets = {} } = {}) {
  const t0 = Date.now();
  for (let i = 0; i < j.steps.length; i++) {
    try { await browserStep(j, page, j.steps[i], secrets); }
    catch (e) { return { ok: false, step: i + 1, ms: Date.now() - t0, error: browserWhy(j.steps[i], e, secrets) }; }
  }
  return { ok: true, ms: Date.now() - t0 };
}

/* starting points for the admin's "add a journey" */
export const TEMPLATES = {
  login: { name: 'Log in and reach the dashboard', kind: 'browser', every: 30, steps: [
    { do: 'goto', url: '/login' }, { do: 'fill', sel: 'input[type=email]', value: '{{secret:PRODUCT_TEST_EMAIL}}' },
    { do: 'fill', sel: 'input[type=password]', value: '{{secret:PRODUCT_TEST_PASSWORD}}' }, { do: 'click', sel: 'button[type=submit]' },
    { do: 'url', has: '/dashboard' }, { do: 'not-see', text: 'Something went wrong' }] },
  signup: { name: 'Sign-up page works', kind: 'browser', every: 60, steps: [{ do: 'goto', url: '/signup' }, { do: 'see', sel: 'form' }, { do: 'see', sel: 'input[type=email]' }] },
  pricing: { name: 'Pricing reaches checkout', kind: 'browser', every: 60, steps: [{ do: 'goto', url: '/pricing' }, { do: 'click', text: 'Start' }, { do: 'url', has: 'checkout.stripe.com' }] },
  api: { name: 'Health route present and locked', kind: 'http', every: 60, steps: [{ do: 'request', url: '/api/t19-health', expect: 401, contains: '"t19":"health"' }] }
};
