/* A small engine for the Magic pages: a list of records kept in one localStorage key
 * (synced to the private repo by ../sync.js), shown as tiles or rows, searchable and
 * filterable, edited in a dialog with notes, a sub-list, photos and video links. */
window.MagicCollection = function (cfg) {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const ICON = {
    x: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    up: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    check: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };
  const pref = (k, v) => { const key = `magic:${cfg.key}:${k}`; if (v === undefined) return localStorage.getItem(key); localStorage.setItem(key, v); };

  let data = (() => { try { return JSON.parse(localStorage.getItem(cfg.key)); } catch (e) { return null; } })();
  const unlocked = () => window.Stash && window.Stash.unlocked();
  if (!data && unlocked()) data = { [cfg.root]: [] };
  const list = () => (data && data[cfg.root]) || [];
  const save = () => { localStorage.setItem(cfg.key, JSON.stringify(data)); };

  let view = pref('view') || 'tiles', q = '', filter = pref('filter') || 'all', sort = pref('sort') || cfg.sorts[0][0];

  /* ---------- covers ---------- */
  const ytId = u => { const m = String(u).match(/(?:youtu\.be\/|v=|shorts\/|embed\/)([\w-]{11})/); return m ? m[1] : null; };
  function coverHtml(r) {
    if (r.images && r.images.length) return `<img data-img="${esc(r.images[0])}" alt="">`;
    const yt = (r.links || []).map(ytId).find(Boolean) || ytId(r.link || '');
    if (yt) return `<img src="https://img.youtube.com/vi/${yt}/hqdefault.jpg" alt="" loading="lazy">`;
    return cfg.glyph(r);
  }
  async function hydrate(root) {
    for (const img of root.querySelectorAll('img[data-img]')) {
      const url = await window.Stash.imageUrl(img.dataset.img);
      if (url) img.src = url; else img.replaceWith(Object.assign(document.createElement('span'), { className: 'hint', textContent: 'Unlock to see' }));
    }
  }

  /* ---------- browse ---------- */
  function shown() {
    const s = q.trim().toLowerCase();
    let rows = list().filter(r => filter === 'all' || cfg.filterOf(r) === filter);
    if (s) rows = rows.filter(r => JSON.stringify([r.title, r.notes, r.by, r.occasion, (r.items || []).map(t => t.name + ' ' + (t.note || ''))]).toLowerCase().includes(s));
    const by = cfg.sorts.find(x => x[0] === sort) || cfg.sorts[0];
    return rows.sort(by[2]);
  }
  function render() {
    const app = $('#app');
    if (!data) { app.innerHTML = `<div class="locked">Unlock Stash with your PIN to load this page.</div>`; return; }
    const counts = {}; list().forEach(r => { const f = cfg.filterOf(r); counts[f] = (counts[f] || 0) + 1; });
    const rows = shown();
    app.innerHTML = `
      <div class="tools">
        <label class="visually-hidden" for="q">Search</label>
        <input class="search" id="q" type="search" placeholder="Search ${esc(cfg.plural)}" value="${esc(q)}" autocomplete="off">
        <label class="visually-hidden" for="sort">Sort</label>
        <select class="select" id="sort">${cfg.sorts.map(([k, t]) => `<option value="${k}"${k === sort ? ' selected' : ''}>${t}</option>`).join('')}</select>
        <div class="seg" role="group" aria-label="View"><button type="button" data-view="tiles" aria-pressed="${view === 'tiles'}">Tiles</button><button type="button" data-view="list" aria-pressed="${view === 'list'}">List</button></div>
        <button class="btn primary" type="button" data-new>New ${esc(cfg.noun)}</button>
      </div>
      <div class="chips" role="group" aria-label="Filter">
        <button class="chip" data-f="all" aria-pressed="${filter === 'all'}">All<small>${list().length}</small></button>
        ${cfg.filters.filter(f => counts[f]).map(f => `<button class="chip" data-f="${esc(f)}" aria-pressed="${filter === f}">${esc(f)}<small>${counts[f]}</small></button>`).join('')}
      </div>
      ${!list().length ? `<div class="empty"><p>${esc(cfg.empty)}</p><button class="btn primary" type="button" data-new>New ${esc(cfg.noun)}</button></div>`
        : !rows.length ? `<div class="empty"><p>Nothing matches.</p></div>`
        : view === 'tiles' ? `<ul class="grid">${rows.map(tile).join('')}</ul>` : `<ul class="rows">${rows.map(row).join('')}</ul>`}`;
    hydrate(app);
  }
  const quick = r => cfg.quick ? `<button class="qcheck" type="button" data-quick="${r.id}" aria-pressed="${cfg.quick.is(r)}" aria-label="${esc(cfg.quick.label)}: ${esc(r.title)}">${ICON.check}</button>` : '';
  const tile = r => `<li><div class="tile" role="button" tabindex="0" data-open="${r.id}">
      <div class="cover">${coverHtml(r)}${cfg.badge(r)}</div>
      <div class="tbody"><div style="display:flex;justify-content:space-between;gap:8px;align-items:start"><h3>${esc(r.title)}</h3>${quick(r)}</div><p class="meta">${cfg.meta(r)}</p></div>
    </div></li>`;
  const row = r => `<li><div class="row" role="button" tabindex="0" data-open="${r.id}">
      <span class="thumb">${coverHtml(r)}</span>
      <span><h3>${esc(r.title)}</h3><span class="meta">${cfg.meta(r)}</span></span>
      <span class="row-end">${cfg.badge(r)}${quick(r)}</span>
    </div></li>`;

  /* ---------- editor ---------- */
  const dlg = document.createElement('dialog'); dlg.className = 'ed'; document.body.appendChild(dlg);
  let draft = null;
  function field(f) {
    const v = draft[f.k] ?? '';
    const id = 'f-' + f.k;
    if (f.type === 'textarea') return `<label class="f wide" for="${id}">${f.label}<textarea id="${id}" name="${f.k}" placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea></label>`;
    if (f.type === 'select') return `<label class="f" for="${id}">${f.label}<select id="${id}" name="${f.k}">${f.options.map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    const dl = f.suggest ? `<datalist id="dl-${f.k}">${[...new Set(list().map(r => r[f.k]).filter(Boolean))].map(o => `<option value="${esc(o)}">`).join('')}</datalist>` : '';
    return `<label class="f${f.wide ? ' wide' : ''}" for="${id}">${f.label}<input id="${id}" name="${f.k}" type="${f.type || 'text'}" value="${esc(v)}" placeholder="${esc(f.placeholder || '')}"${f.required ? ' required' : ''}${f.suggest ? ` list="dl-${f.k}"` : ''} autocomplete="off">${dl}</label>`;
  }
  function subHtml() {
    const s = cfg.sub, items = draft.items || [];
    return `<div class="sub"><div class="sub-head"><span>${s.label}</span><button class="btn sm" type="button" data-sub-add>Add</button></div>
      <ol>${items.map((t, i) => `<li class="${s.check ? '' : 'nocheck'}${t.done ? ' done' : ''}" data-i="${i}">
        ${s.check ? `<input type="checkbox" data-sub-done aria-label="Done"${t.done ? ' checked' : ''}>` : `<span class="num">${i + 1}</span>`}
        <input type="text" data-sub-name value="${esc(t.name)}" placeholder="${esc(s.placeholder)}" aria-label="Name">
        <input type="text" class="note" data-sub-note value="${esc(t.note || '')}" placeholder="Note" aria-label="Note">
        <span class="ctl"><button class="icon-btn" type="button" data-sub-up aria-label="Move up"${i ? '' : ' disabled'}>${ICON.up}</button><button class="icon-btn" type="button" data-sub-del aria-label="Remove">${ICON.x}</button></span>
      </li>`).join('')}</ol>${items.length ? '' : `<p class="hint">${esc(s.empty)}</p>`}</div>`;
  }
  function mediaHtml() {
    const vids = (draft.links || []).filter(Boolean);
    return `<div class="sub"><div class="sub-head"><span>Photos</span><span class="hint">Saved to your private repo</span></div>
        <div class="pics">${(draft.images || []).map((p, i) => `<div class="pic"><img data-img="${esc(p)}" alt=""><button type="button" data-pic-del="${i}" aria-label="Remove photo">${ICON.x}</button></div>`).join('')}
        <label class="addpic">Add photo<input type="file" accept="image/*" multiple hidden data-pic-add></label></div></div>
      <label class="f wide" for="f-links">Video links <span class="hint">One per line. YouTube links show a preview.</span><textarea id="f-links" name="links" style="min-height:70px" placeholder="https://youtu.be/…">${esc(vids.join('\n'))}</textarea></label>
      ${vids.length ? `<div class="vids">${vids.map(u => { const y = ytId(u); return `<a class="vid" href="${esc(u)}" target="_blank" rel="noopener">${y ? `<img src="https://img.youtube.com/vi/${y}/mqdefault.jpg" alt="">` : ''}<span>${esc(y ? 'Watch on YouTube' : u.replace(/^https?:\/\//, '').slice(0, 40))}</span></a>`; }).join('')}</div>` : ''}`;
  }
  function openEditor(id) {
    const r = list().find(x => x.id === id);
    draft = r ? JSON.parse(JSON.stringify(r)) : { id: uid(), title: '', items: [], images: [], links: [], ...cfg.defaults() };
    dlg.dataset.isNew = r ? '' : '1';
    paintEditor();
    dlg.showModal();
    setTimeout(() => { const t = dlg.querySelector('[name="title"]'); if (t && !r) t.focus(); }, 30);
  }
  function readForm() {
    const f = dlg.querySelector('form'); if (!f) return;
    for (const fl of cfg.fields) { const el = f.elements[fl.k]; if (el) draft[fl.k] = fl.type === 'number' ? (el.value === '' ? '' : +el.value) : el.value; }
    const l = f.elements.links; if (l) draft.links = l.value.split('\n').map(s => s.trim()).filter(Boolean);
    dlg.querySelectorAll('[data-i]').forEach(li => { const t = draft.items[+li.dataset.i]; if (!t) return; t.name = li.querySelector('[data-sub-name]').value; t.note = li.querySelector('[data-sub-note]').value; const c = li.querySelector('[data-sub-done]'); if (c) t.done = c.checked; });
  }
  function paintEditor() {
    const isNew = dlg.dataset.isNew === '1';
    dlg.innerHTML = `<form method="dialog">
      <div class="ed-head"><h2>${isNew ? `New ${esc(cfg.noun)}` : esc(draft.title || cfg.noun)}</h2><button class="icon-btn" type="button" data-close aria-label="Close">${ICON.x}</button></div>
      <div class="ed-body">
        <div class="fgrid">${cfg.fields.map(field).join('')}</div>
        ${subHtml()}
        ${mediaHtml()}
      </div>
      <div class="ed-foot">${isNew ? '' : `<button class="btn danger" type="button" data-delete>Delete</button>`}<span class="r"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></span></div>
    </form>`;
    hydrate(dlg);
  }
  dlg.addEventListener('click', async e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.hasAttribute('data-close')) { dlg.close(); return; }
    readForm();
    const li = t.closest('[data-i]'), i = li ? +li.dataset.i : -1;
    if (t.hasAttribute('data-sub-add')) { draft.items.push({ id: uid(), name: '', note: '', done: false }); paintEditor(); const n = dlg.querySelectorAll('[data-sub-name]'); n[n.length - 1].focus(); }
    else if (t.hasAttribute('data-sub-del')) { draft.items.splice(i, 1); paintEditor(); }
    else if (t.hasAttribute('data-sub-up') && i > 0) { [draft.items[i - 1], draft.items[i]] = [draft.items[i], draft.items[i - 1]]; paintEditor(); }
    else if (t.hasAttribute('data-pic-del')) { draft.images.splice(+t.dataset.picDel, 1); paintEditor(); }
    else if (t.hasAttribute('data-delete')) {
      if (!confirm(`Delete “${draft.title}”? Its photos stay in your repo.`)) return;
      data[cfg.root] = list().filter(x => x.id !== draft.id); save(); dlg.close(); render();
    }
  });
  dlg.addEventListener('change', async e => {
    if (e.target.hasAttribute('data-sub-done')) { readForm(); paintEditor(); return; }
    if (!e.target.hasAttribute('data-pic-add')) return;
    readForm();
    const files = [...e.target.files]; if (!files.length) return;
    toast(`Uploading ${files.length} photo${files.length > 1 ? 's' : ''}…`);
    try { for (const f of files) draft.images.push(await window.Stash.putImage(f)); toast('Photo saved'); }
    catch (x) { toast(x.message); }
    paintEditor();
  });
  dlg.addEventListener('submit', e => {
    e.preventDefault(); readForm();
    draft.title = (draft.title || '').trim() || `Untitled ${cfg.noun}`;
    draft.items = (draft.items || []).filter(t => t.name.trim());
    draft.updated = Date.now(); if (!draft.created) draft.created = draft.updated;
    const arr = list(), i = arr.findIndex(x => x.id === draft.id);
    if (i >= 0) arr[i] = draft; else arr.push(draft);
    save(); dlg.close(); render();
  });

  /* ---------- page events ---------- */
  document.addEventListener('click', e => {
    if (dlg.open) return;
    const qb = e.target.closest('[data-quick]');
    if (qb) { e.stopPropagation(); const r = list().find(x => x.id === qb.dataset.quick); cfg.quick.toggle(r); r.updated = Date.now(); save(); render(); return; }
    const o = e.target.closest('[data-open]'); if (o) return openEditor(o.dataset.open);
    if (e.target.closest('[data-new]')) return openEditor(null);
    const v = e.target.closest('[data-view]'); if (v) { view = v.dataset.view; pref('view', view); render(); }
    const f = e.target.closest('[data-f]'); if (f) { filter = f.dataset.f; pref('filter', filter); render(); }
  });
  document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-open]')) { e.preventDefault(); openEditor(e.target.dataset.open); } });
  document.addEventListener('input', e => { if (e.target.id === 'q') { q = e.target.value; const pos = e.target.selectionStart; render(); const n = $('#q'); n.focus(); n.setSelectionRange(pos, pos); } });
  document.addEventListener('change', e => { if (e.target.id === 'sort') { sort = e.target.value; pref('sort', sort); render(); } });
  addEventListener('stash:unlocked', () => { if (!data) { try { data = JSON.parse(localStorage.getItem(cfg.key)); } catch (x) {} if (!data) data = { [cfg.root]: [] }; } render(); });

  let tt; function toast(m) { let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); } el.textContent = m; clearTimeout(tt); tt = setTimeout(() => el.remove(), 2600); }
  render();
};
