/* Stash sync
 * Mirrors each page's own localStorage keys to one JSON file in a private GitHub repo.
 * Pages keep using localStorage exactly as before; this script loads the latest copy
 * when a page opens and saves changes back a moment after they happen.
 *
 * Load it first in <head>:  <script src="../sync.js" data-app="games"></script>
 * data-app picks which keys belong to the page (see APPS). Leave it out on pages with no data.
 * data-ui="off" hides the badge and lock screen (used by tools/migrate.html).
 *
 * Security: the GitHub token can only touch the private data repo. It is stored in this
 * browser encrypted with your PIN (AES-GCM, key from PBKDF2-SHA256, 600k rounds).
 */
(function () {
  'use strict';

  const OWNER = 'rishabhmagic', REPO = 'stash-data', BRANCH = 'main';
  const APPS = {
    games: /^(games-|ssfish-|boss-checklists-)|-boss-(checklist|images)-v1(-started)?$/,
    anime: /^animeTracker\./,
    interviews: /^interview-tracker\./,
    magic: /^magic-moves\./,
    routines: /^magic-routines\./,
    learn: /^magic-learn\./
  };
  const ITER = 600000, REMEMBER_DAYS = 30, DEBOUNCE = 1500, REPULL_AFTER = 30000;

  const me = document.currentScript;
  const APP = (me && me.dataset.app) || '';
  const UI = !(me && me.dataset.ui === 'off');
  const HOME = (me && me.getAttribute('src') || 'sync.js').replace(/sync\.js.*$/, '') || './';
  const RE = APPS[APP];

  /* ---------- raw storage (bypasses the hooks below) ---------- */
  const SP = Storage.prototype;
  const rawGet = SP.getItem, rawSet = SP.setItem, rawRemove = SP.removeItem;
  const ls = localStorage, ss = sessionStorage;
  const get = (k, s = ls) => rawGet.call(s, k);
  const set = (k, v, s = ls) => rawSet.call(s, k, v);
  const del = (k, s = ls) => rawRemove.call(s, k);
  const getJ = (k, s) => { try { return JSON.parse(get(k, s)); } catch (e) { return null; } };
  const setJ = (k, v, s) => set(k, JSON.stringify(v), s);

  const metaKey = a => 'stash:meta:' + a;
  const meta = a => getJ(metaKey(a)) || { sha: null, dirty: false, dirtyAt: 0, pulledAt: 0 };
  const setMeta = (a, m) => setJ(metaKey(a), m);

  /* ---------- watch the page's writes ---------- */
  if (RE) {
    const touched = (store, k) => store === ls && typeof k === 'string' && RE.test(k);
    SP.setItem = function (k, v) {
      const watch = touched(this, k), before = watch ? get(k) : null;
      rawSet.call(this, k, v);
      if (watch && before !== String(v)) markDirty();
    };
    SP.removeItem = function (k) {
      const watch = touched(this, k) && get(k) !== null;
      rawRemove.call(this, k);
      if (watch) markDirty();
    };
  }

  /* ---------- encoding ---------- */
  function b64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function unb64(b) {
    const bin = atob(b.replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
  }
  const toHex = buf => [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');
  const fromHex = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));

  /* Collect an app's keys. JSON values are stored parsed so the files in the repo stay readable. */
  function collect(app) {
    const re = APPS[app], data = {}, text = {};
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (!re.test(k)) continue;
      const v = get(k);
      let parsed, ok = false;
      try { parsed = JSON.parse(v); ok = JSON.stringify(parsed) === v; } catch (e) {}
      if (ok) data[k] = parsed; else text[k] = v;
    }
    return { data, text };
  }
  function fileBody(app, payload) {
    return JSON.stringify({ app, updated: new Date().toISOString(), data: payload.data, text: payload.text }, null, 1);
  }
  function keysOf(file) {
    const out = {};
    Object.entries(file.data || {}).forEach(([k, v]) => { out[k] = JSON.stringify(v); });
    Object.entries(file.text || {}).forEach(([k, v]) => { out[k] = v; });
    return out;
  }
  /* Write a remote file into localStorage. Returns true if anything changed. */
  function apply(app, file) {
    const re = APPS[app], next = keysOf(file);
    let changed = false;
    const local = [];
    for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (re.test(k)) local.push(k); }
    local.forEach(k => { if (!(k in next)) { del(k); changed = true; } });
    Object.entries(next).forEach(([k, v]) => { if (get(k) !== v) { set(k, v); changed = true; } });
    return changed;
  }

  /* ---------- GitHub ---------- */
  const API = `https://api.github.com/repos/${OWNER}/${REPO}`;
  let token = null;
  function gh(path, opts = {}, tok = token) {
    return fetch(API + path, {
      cache: 'no-store', ...opts,
      headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) }
    });
  }
  async function getFile(path, tok = token) {
    const r = await gh(`/contents/${path}?ref=${BRANCH}`, {}, tok);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('GitHub said ' + r.status);
    const j = await r.json();
    let text;
    if (j.content && j.encoding === 'base64') text = unb64(j.content);
    else {                                   // files over 1 MB come back without content
      const raw = await gh(`/contents/${path}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw+json' } }, tok);
      if (!raw.ok) throw new Error('GitHub said ' + raw.status);
      text = await raw.text();
    }
    return { sha: j.sha, file: JSON.parse(text) };
  }
  async function putFile(path, body, sha, message, tok = token) {
    const r = await gh(`/contents/${path}`, {
      method: 'PUT',
      body: JSON.stringify({ message, content: b64(body), branch: BRANCH, ...(sha ? { sha } : {}) })
    }, tok);
    if (r.status === 409 || r.status === 422) { const e = new Error('conflict'); e.conflict = true; throw e; }
    if (!r.ok) throw new Error('GitHub said ' + r.status);
    return (await r.json()).content.sha;
  }
  const dataPath = app => `data/${app}.json`;
  const device = () => (/Mobi|Android|iPhone|iPad/.test(navigator.userAgent) ? 'phone' : 'computer');

  /* ---------- sync ---------- */
  let timer = null, pushing = false, pushAgain = false, status = 'idle', lastError = '';
  /* Writes a page makes while it is still loading are not edits (it is re-saving what it just read).
     They are ignored until the first pull finishes; that pull then compares contents and uploads real differences. */
  let ready = false;

  function markDirty() {
    if (!ready) return;
    const m = meta(APP);
    m.dirty = true; m.dirtyAt = Date.now();
    setMeta(APP, m);
    if (!token) return setStatus('locked');
    if (!m.pulledAt) return;                 // never pushed before the first pull lands
    setStatus('saving');
    clearTimeout(timer);
    timer = setTimeout(push, DEBOUNCE);
  }

  async function push() {
    clearTimeout(timer); timer = null;
    if (!RE || !token) return;
    if (pushing) { pushAgain = true; return; }
    pushing = true; setStatus('saving');
    try {
      for (let tries = 0; tries < 3; tries++) {
        const m = meta(APP);
        if (!m.dirty) break;
        const startedAt = m.dirtyAt;
        try {
          const sha = await putFile(dataPath(APP), fileBody(APP, collect(APP)), m.sha, `${APP}: update from ${device()}`);
          const now = meta(APP);
          setMeta(APP, { ...now, sha, dirty: now.dirtyAt !== startedAt, pulledAt: now.pulledAt || Date.now() });
          break;
        } catch (e) {
          if (!e.conflict) throw e;
          // Another device saved meanwhile. This edit is newer, so it wins; the other copy stays in the repo history.
          const remote = await getFile(dataPath(APP));
          setMeta(APP, { ...meta(APP), sha: remote ? remote.sha : null });
        }
      }
      setStatus(meta(APP).dirty ? 'saving' : 'ok');
    } catch (e) {
      lastError = e.message; setStatus('error');
    } finally {
      pushing = false;
      if (pushAgain || (meta(APP).dirty && status !== 'error')) { pushAgain = false; timer = setTimeout(push, DEBOUNCE); }
    }
  }

  async function pull(reason) {
    if (!RE || !token) return;
    setStatus('loading');
    try {
      const remote = await getFile(dataPath(APP));
      const m = meta(APP);
      if (!remote) {                          // first time this app is synced: upload what this browser has
        setMeta(APP, { ...m, sha: null, pulledAt: Date.now(), dirty: Object.keys(keysOf(collect(APP))).length > 0, dirtyAt: m.dirtyAt || Date.now() });
        return meta(APP).dirty ? push() : setStatus('ok');
      }
      if (m.dirty && m.pulledAt) {
        if (remote.sha === m.sha) { setMeta(APP, { ...m, pulledAt: Date.now() }); return push(); }
        // Both sides changed. The newer one wins; the other is kept, never thrown away.
        const remoteAt = Date.parse(remote.file.updated) || 0;
        if (m.dirtyAt > remoteAt) { setMeta(APP, { ...m, sha: remote.sha, pulledAt: Date.now() }); return push(); }
        await putFile(`conflicts/${APP}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
          fileBody(APP, collect(APP)), null, `${APP}: keep older unsynced copy from ${device()}`).catch(() => {});
      }
      if (remote.sha === m.sha && m.pulledAt) {
        // Nothing new on GitHub. Upload anything this browser changed while locked or loading.
        setMeta(APP, { ...m, dirty: false, pulledAt: Date.now() });
        if (!same(keysOf(remote.file), keysOf(collect(APP)))) { setMeta(APP, { ...meta(APP), dirty: true, dirtyAt: Date.now() }); return push(); }
        return setStatus('ok');
      }
      setMeta(APP, { sha: remote.sha, dirty: false, dirtyAt: 0, pulledAt: Date.now() });
      if (apply(APP, remote.file)) return reloadOnce();
      setStatus('ok');
    } catch (e) {
      lastError = e.message; setStatus('error');
    } finally {
      ready = true;
    }
  }
  function same(a, b) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every(k => a[k] === b[k]);
  }
  function reloadOnce() {
    const k = 'stash:reloaded:' + APP, last = +get(k, ss) || 0;
    if (Date.now() - last < 5000) return setStatus('ok');     // never loop
    set(k, String(Date.now()), ss);
    location.reload();
  }

  /* Flush when the tab is hidden; pick up other devices' changes when it comes back. */
  document.addEventListener('visibilitychange', () => {
    if (!token || !RE) return;
    if (document.visibilityState === 'hidden') { if (timer) push(); }
    else if (!pushing && !meta(APP).dirty && Date.now() - meta(APP).pulledAt > REPULL_AFTER) pull('focus');
  });
  window.addEventListener('beforeunload', e => {
    if (RE && token && (timer || pushing)) { push(); e.preventDefault(); e.returnValue = ''; }
  });

  /* ---------- vault (token encrypted with PIN) ---------- */
  async function keyFrom(pin, salt, iter) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(tok, pin) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFrom(pin, salt, ITER), new TextEncoder().encode(tok));
    setJ('stash:vault', { v: 1, iter: ITER, salt: toHex(salt), iv: toHex(iv), ct: toHex(ct) });
  }
  async function unseal(pin) {
    const v = getJ('stash:vault');
    if (!v) throw new Error('No saved token on this device');
    try {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(v.iv) }, await keyFrom(pin, fromHex(v.salt), v.iter), fromHex(v.ct));
      return new TextDecoder().decode(pt);
    } catch (e) { throw new Error('Wrong PIN'); }
  }
  function remembered() {
    const r = getJ('stash:device');
    if (r && r.exp > Date.now()) return r.t;
    if (r) del('stash:device');
    return null;
  }
  async function checkToken(tok) {
    const r = await gh('', {}, tok);
    if (r.status === 401) throw new Error('GitHub rejected that token. It may be incomplete, expired, deleted or regenerated.');
    if (r.status === 404) throw new Error(`That token can't see ${OWNER}/${REPO}. Give it access to that repo.`);
    if (!r.ok) throw new Error('GitHub said ' + r.status);
  }
  function startSession(tok, remember) {
    token = tok;
    set('stash:token', tok, ss);
    if (remember) setJ('stash:device', { t: tok, exp: Date.now() + REMEMBER_DAYS * 864e5 });
    del('stash:skip', ss);
    closeLock();
    if (RE) pull('unlock'); else setStatus('ok');
    dispatchEvent(new Event('stash:unlocked'));
  }
  function lock() {
    token = null; del('stash:token', ss); del('stash:device');
    setStatus('locked'); openLock();
  }
  function forget() {
    ['stash:vault', 'stash:device'].forEach(k => del(k));
    Object.keys(APPS).forEach(a => del(metaKey(a)));
    token = null; del('stash:token', ss);
    setStatus('locked'); openLock();
  }

  /* ---------- UI (shadow DOM, so page styles can't touch it and it can't touch them) ---------- */
  let root = null, badge = null, panel = null, overlay = null;
  const LABEL = { idle: 'Stash', ok: 'Synced', saving: 'Saving…', loading: 'Loading…', locked: 'Locked', error: 'Not synced' };

  function setStatus(s) {
    status = s;
    if (!badge) return;
    badge.dataset.s = s;
    badge.querySelector('span').textContent = RE ? LABEL[s] : (token ? 'Stash' : 'Locked');
    badge.title = s === 'error' ? 'Changes are safe in this browser. Sync failed: ' + lastError : 'Stash: ' + LABEL[s];
    if (panel) renderPanel();
  }

  const CSS = `
    :host{all:initial}
    *{box-sizing:border-box;font-family:"Public Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
    .badge{position:fixed;left:12px;bottom:12px;z-index:2147483646;display:flex;align-items:center;gap:7px;
      padding:6px 11px 6px 9px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:rgba(23,23,21,.86);
      color:#f6f6f4;font-size:12px;line-height:1;cursor:pointer;backdrop-filter:blur(8px);opacity:.55;transition:opacity .15s}
    .badge:hover,.badge:focus-visible,.badge[data-s=error],.badge[data-s=saving]{opacity:1}
    .badge i{width:8px;height:8px;border-radius:50%;background:#8a8a84}
    .badge[data-s=ok] i{background:#4cc27f}.badge[data-s=saving] i,.badge[data-s=loading] i{background:#f6f6f4}
    .badge[data-s=error] i{background:#ef5350}
    .panel{position:fixed;left:12px;bottom:48px;z-index:2147483646;width:250px;padding:12px;border-radius:16px;
      background:#fff;color:#171715;border:1px solid #e0e0dc;box-shadow:0 10px 30px rgba(23,23,21,.18);font-size:13px}
    .panel p{margin:0 0 10px;color:#6b6b66;line-height:1.4}
    .panel a,.panel button{display:block;width:100%;text-align:left;margin:2px 0;padding:8px 10px;border-radius:10px;border:0;
      background:transparent;color:#171715;font-size:13px;text-decoration:none;cursor:pointer}
    .panel a:hover,.panel button:hover{background:#f1f1ee}
    .ov{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;padding:20px;
      background:rgba(23,23,21,.55);backdrop-filter:blur(10px)}
    .card{width:min(380px,100%);padding:26px;border-radius:20px;background:#fff;color:#171715;
      border:1px solid #e0e0dc;box-shadow:0 20px 60px rgba(23,23,21,.25)}
    h2{margin:0 0 6px;font-size:20px;font-weight:650;letter-spacing:-.01em}
    .sub{margin:0 0 18px;color:#6b6b66;font-size:13.5px;line-height:1.45}
    label{display:block;margin:0 0 12px;font-size:12.5px;color:#6b6b66}
    input[type=password],input[type=text]{display:block;width:100%;margin-top:5px;padding:10px 14px;border-radius:12px;
      border:1px solid #cfcfca;background:#fff;color:#171715;font-size:15px}
    input:focus{outline:2px solid #171715;outline-offset:1px}
    .row{display:flex;align-items:center;gap:8px;margin:4px 0 16px;font-size:13px;color:#34342f}
    .go{width:100%;padding:12px;border:0;border-radius:999px;background:#171715;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
    .go:hover{background:#34342f}
    .go:disabled{opacity:.6;cursor:wait}
    .err{min-height:18px;margin:10px 0 0;color:#b3261e;font-size:13px}
    .links{display:flex;justify-content:space-between;gap:10px;margin-top:14px;font-size:12.5px}
    .links button{border:0;background:none;color:#6b6b66;cursor:pointer;padding:0;font-size:12.5px}
    .links button:hover{color:#171715}
    .links a{color:#171715}
  `;

  /* A slim bar back to the Stash home on every tracker page (the Magic pages have their own tabs). */
  function mountNav() {
    if (!UI || !APP || document.querySelector('.mnav') || document.getElementById('stash-nav')) return;
    const host = document.createElement('div');
    host.id = 'stash-nav';
    host.style.cssText = 'display:block;position:relative;z-index:2147483640';
    const sh = host.attachShadow({ mode: 'open' });
    const title = (document.title || '').replace(/\s*[·|-]\s*Stash.*$/i, '').trim();
    sh.innerHTML = `<style>
      :host{all:initial}
      nav{display:flex;align-items:center;gap:10px;height:40px;padding:0 16px;background:rgba(23,23,21,.94);backdrop-filter:blur(8px);border-bottom:1px solid rgba(255,255,255,.08);font:500 14px/1 "Public Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#e8e8ec}
      a{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px 0 6px;border-radius:999px;color:#e8e8ec;text-decoration:none;font-weight:600}
      a:hover{background:rgba(255,255,255,.1)}
      a:focus-visible{outline:2px solid #f6f6f4;outline-offset:2px}
      svg{width:16px;height:16px}
      span{color:#a8a8b3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    </style><nav aria-label="Stash"><a href="${HOME}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Stash</a><span>${title.replace(/[<>&]/g, '')}</span></nav>`;
    document.body.prepend(host);
  }

  function mount() {
    mountNav();
    if (root || !UI) return;
    const host = document.createElement('div');
    host.id = 'stash-sync';
    document.body.appendChild(host);
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style>`;
    badge = document.createElement('button');
    badge.className = 'badge';
    badge.innerHTML = '<i></i><span>Stash</span>';
    badge.onclick = () => (panel ? closePanel() : openPanel());
    root.appendChild(badge);
    setStatus(token ? (RE ? status : 'ok') : 'locked');
    if (!token && !get('stash:skip', ss)) openLock();
  }

  function openPanel() {
    panel = document.createElement('div');
    panel.className = 'panel';
    root.appendChild(panel);
    renderPanel();
    setTimeout(() => document.addEventListener('click', outside, true));
  }
  function outside(e) { if (!e.composedPath().includes(root.host)) closePanel(); }
  function closePanel() { if (panel) panel.remove(); panel = null; document.removeEventListener('click', outside, true); }
  function renderPanel() {
    const m = RE ? meta(APP) : null;
    const when = m && m.pulledAt ? new Date(m.pulledAt).toLocaleString() : 'never';
    const msg = !token ? 'Locked. This page only shows what is saved in this browser.'
      : status === 'error' ? 'Sync failed: ' + lastError + '. Your changes are safe in this browser.'
      : RE ? 'Last loaded ' + when + '.' : 'Unlocked.';
    panel.innerHTML = `<p>${msg}</p>
      <a href="${HOME}">⌂ Stash home</a>
      ${token && RE ? '<button data-a="sync">↻ Sync now</button>' : ''}
      ${token ? '<button data-a="lock">🔒 Lock</button>' : '<button data-a="unlock">🔓 Unlock</button>'}`;
    panel.querySelectorAll('button').forEach(b => b.onclick = () => {
      const a = b.dataset.a; closePanel();
      if (a === 'sync') meta(APP).dirty ? push() : pull('manual');
      if (a === 'lock') lock();
      if (a === 'unlock') openLock();
    });
  }

  function openLock() {
    if (!root || overlay) return;
    const hasVault = !!get('stash:vault');
    overlay = document.createElement('div');
    overlay.className = 'ov';
    overlay.innerHTML = hasVault ? `
      <form class="card" autocomplete="off">
        <h2>Unlock Stash</h2>
        <p class="sub">Enter your PIN to load and sync your data.</p>
        <label>PIN<input type="password" name="pin" inputmode="numeric" autocomplete="current-password" required autofocus></label>
        <div class="row"><input type="checkbox" id="rem" name="rem"><label for="rem" style="margin:0">Stay unlocked on this device for ${REMEMBER_DAYS} days</label></div>
        <button class="go">Unlock</button>
        <p class="err"></p>
        <div class="links"><button type="button" data-a="skip">Not now</button><button type="button" data-a="forget">Use a different token</button></div>
      </form>` : `
      <form class="card" autocomplete="off">
        <h2>Set up Stash on this device</h2>
        <p class="sub">Paste your GitHub token once. It is saved in this browser, locked with a PIN you choose.</p>
        <label>GitHub token<input type="text" name="tok" placeholder="github_pat_…" autocomplete="off" autocapitalize="off" spellcheck="false" required autofocus></label>
        <label>Choose a PIN (6+ characters)<input type="password" name="pin" minlength="6" autocomplete="new-password" required></label>
        <label>Repeat PIN<input type="password" name="pin2" minlength="6" autocomplete="new-password" required></label>
        <div class="row"><input type="checkbox" id="rem" name="rem"><label for="rem" style="margin:0">Stay unlocked on this device for ${REMEMBER_DAYS} days</label></div>
        <button class="go">Save and unlock</button>
        <p class="err"></p>
        <div class="links"><button type="button" data-a="skip">Not now</button></div>
      </form>`;
    root.appendChild(overlay);
    const f = overlay.querySelector('form'), err = overlay.querySelector('.err'), go = overlay.querySelector('.go');
    setTimeout(() => f.querySelector('input').focus(), 30);
    overlay.querySelectorAll('[data-a]').forEach(b => b.onclick = () => {
      if (b.dataset.a === 'skip') { set('stash:skip', '1', ss); closeLock(); }
      if (b.dataset.a === 'forget') { del('stash:vault'); closeLock(); openLock(); }
    });
    f.onsubmit = async e => {
      e.preventDefault();
      err.textContent = ''; go.disabled = true;
      const v = Object.fromEntries(new FormData(f));
      try {
        if (hasVault) {
          go.textContent = 'Unlocking…';
          startSession(await unseal(v.pin), !!v.rem);
        } else {
          if (v.pin !== v.pin2) throw new Error("The PINs don't match");
          go.textContent = 'Checking token…';
          const tok = v.tok.replace(/\s+/g, '');
          await checkToken(tok);
          await seal(tok, v.pin);
          startSession(tok, !!v.rem);
        }
      } catch (x) {
        err.textContent = x.message; go.disabled = false;
        go.textContent = hasVault ? 'Unlock' : 'Save and unlock';
      }
    };
  }
  function closeLock() { if (overlay) overlay.remove(); overlay = null; }

  /* Remember the last tracker opened, for the home page's "pick up where you left off". */
  if (APP && UI) { try { const v = getJ('stash:visits') || {}; v[location.pathname] = { t: Date.now(), title: (document.title || '').replace(/\s*[·|-]\s*Stash.*$/i, '').trim() }; setJ('stash:visits', v); } catch (e) {} }

  /* ---------- start ---------- */
  token = get('stash:token', ss) || remembered();
  if (token) set('stash:token', token, ss);
  if (token && RE) pull('open');
  else window.addEventListener('load', () => setTimeout(() => { ready = true; }, 300));
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);

  /* ---------- photos: stored as files in the private repo, shown through blob URLs ---------- */
  const blobs = new Map();
  async function shrink(file, max = 1400, q = 0.82) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', q).split(',')[1];
    } finally { URL.revokeObjectURL(url); }
  }
  async function putImage(file) {
    if (!token) throw new Error('Unlock Stash first');
    const b64 = await shrink(file), path = `images/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    const r = await gh(`/contents/${path}`, { method: 'PUT', body: JSON.stringify({ message: 'photo', content: b64, branch: BRANCH }) });
    if (!r.ok) throw new Error('Upload failed: GitHub said ' + r.status);
    return path;
  }
  async function imageUrl(path) {
    if (blobs.has(path)) return blobs.get(path);
    if (!token) return '';
    const p = (async () => {
      const r = await gh(`/contents/${path}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
      if (!r.ok) return '';
      return URL.createObjectURL(await r.blob());
    })();
    blobs.set(path, p);
    return p;
  }

  window.Stash = { putImage, imageUrl, unlocked: () => !!token, OWNER, REPO, APPS, collect, fileBody, getFile, putFile, checkToken, dataPath, lock, forget };
})();
