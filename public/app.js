'use strict';
(function () {
  // ---------- tiny helpers ----------
  const $app = document.getElementById('app');
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v === false || v === null || v === undefined) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) { if (kid === null || kid === undefined || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return el;
  }
  const money = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = () => new Date().toLocaleDateString('en-CA');
  
  let session = null;
  try { session = JSON.parse(sessionStorage.getItem('clinic-stock-session') || 'null'); } catch { session = null; }
  const save = (s) => { session = s; if (s) sessionStorage.setItem('clinic-stock-session', JSON.stringify(s)); else sessionStorage.removeItem('clinic-stock-session'); };

  async function api(method, path, body, raw) {
    const res = await fetch('/api' + path, {
      method, headers: Object.assign({ 'content-type': 'application/json' }, session ? { authorization: 'Bearer ' + session.token } : {}),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (raw && res.ok) return res;
    let j = {};
    try { j = await res.json(); } catch { /* not json */ }
    if (res.status === 401 && session) { save(null); render(); throw new Error('Session ended. Please sign in again.'); }
    if (!res.ok) throw new Error(j.error || 'Request failed (' + res.status + ')');
    return j;
  }
  function toast(msg) { const t = h('div', { class: 'toast', role: 'status' }, msg); document.body.append(t); setTimeout(() => t.remove(), 2600); }

  function modal(title, body) {
    const dlg = h('dialog', {}, h('h1', {}, title), body);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
    return dlg;
  }
  function errBox() { return h('div', { class: 'err', role: 'alert', hidden: true }); }
  function showErr(box, e) { box.textContent = e.message || String(e); box.hidden = false; }
  // wrap a submit handler: disables the button, shows errors
  function form(fields, onSubmit, label, extra) {
    const err = errBox();
    const btn = h('button', { class: 'btn', type: 'submit' }, label);
    const f = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); err.hidden = true; btn.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(f).entries())); } catch (x) { showErr(err, x); } finally { btn.disabled = false; }
    } }, err, fields, h('div', { class: 'row' }, btn, extra));
    return f;
  }
  const field = (label, name, opts = {}) => {
    const id = 'f-' + name + Math.random().toString(36).slice(2, 6);
    let input;
    if (opts.options) input = h('select', { id, name }, opts.options.map(([v, t]) => h('option', { value: v, selected: String(opts.value) === String(v) }, t)));
    else if (opts.area) input = h('textarea', { id, name, maxlength: opts.max }, opts.value || '');
    else input = h('input', { id, name, type: opts.type || 'text', value: opts.value, autocomplete: opts.auto || 'off', inputmode: opts.mode, min: opts.min, step: opts.step, maxlength: opts.max, required: opts.required });
    return h('div', { class: 'field' }, h('label', { for: id }, label), input);
  };

  // ---------- auth screens ----------
  async function authScreen() {
    let needs = false;
    try { needs = (await api('GET', '/setup-status')).needs_setup; } catch (e) { $app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'err' }, e.message))); return; }
    const f = needs
      ? form([field('Your name', 'name', { required: true, auto: 'name' }), field('Username', 'username', { required: true, auto: 'username' }), field('Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' })],
        async (v) => { save(await api('POST', '/setup', v)); render(); }, 'Create admin account')
      : form([field('Username', 'username', { required: true, auto: 'username' }), field('Password', 'password', { type: 'password', auto: 'current-password' })],
        async (v) => { save(await api('POST', '/login', v)); location.hash = '#/dashboard'; render(); }, 'Sign in');
    $app.replaceChildren(h('div', { class: 'auth' }, h('h1', {}, 'Clinic Stock'),
      h('div', { class: 'card' }, needs ? h('p', { class: 'note' }, 'First run. This account becomes the admin and can add agents and viewers.') : null, f)));
  }


  // ---------- shell ----------
  const NAV = [
    ['dashboard', 'Stock', ['admin', 'staff', 'viewer']],
    ['items', 'Items', ['admin', 'staff', 'viewer']],
    ['log', 'Log', ['admin', 'staff', 'viewer']],
    ['team', 'Team', ['admin']],
    ['account', 'Account', ['admin', 'staff', 'viewer']]
  ];
  function shell(active, content) {
    const u = session.user;
    const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, h('div', { class: 'brand' }, 'Clinic Stock'),
      NAV.filter((n) => n[2].includes(u.role)).map((n) => h('a', { href: '#/' + n[0], class: active === n[0] ? 'on' : '', 'aria-current': active === n[0] ? 'page' : false }, n[1])),
      h('div', { class: 'who' }, u.name, h('br'), u.role));
    $app.replaceChildren(h('div', { class: 'shell' }, nav, h('main', {}, content)));
  }
  const canWrite = () => session.user.role !== 'viewer';
  const isAdmin = () => session.user.role === 'admin';
  const stat = (n, label, cls) => h('div', { class: 'stat' }, h('b', { class: cls || '' }, n), h('span', {}, label));
  const todayStr = () => new Date().toLocaleDateString('en-CA');
  const daysTo = (d) => Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(todayStr() + 'T00:00:00Z')) / 86400e3);
  const TYPE = { receive: ['Received', 'ok'], use: ['Used', ''], waste: ['Written off', 'bad'], adjust: ['Count fix', 'warn'] };
  const when = (ts) => ts.slice(0, 16).replace('T', ' ') + ' UTC';

  async function viewDashboard() {
    const d = await api('GET', '/dashboard?today=' + todayStr());
    const stats = h('div', { class: 'stats' }, stat(d.items, 'Items'), stat(money(d.stock_value), 'Stock value'), stat(d.low.length, 'Low stock', d.low.length ? 'neg' : ''), stat(d.expiring.length, 'Expire in 30 days', d.expiring.length ? 'neg' : ''), stat(d.expired.length, 'Expired batches', d.expired.length ? 'neg' : ''));
    const lowList = h('div', { class: 'card' }, h('h2', {}, 'Low stock'), d.low.length ? d.low.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/item/' + x.id }, x.name), h('div', { class: 'muted small' }, x.sku + ' · minimum ' + x.min_qty)), h('span', { class: 'badge bad' }, x.usable + ' ' + x.unit + ' left'))) : h('p', { class: 'muted' }, 'Everything is above its minimum.'));
    const expList = h('div', { class: 'card' }, h('h2', {}, 'Expiring soon'), d.expiring.length ? d.expiring.map((b) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/item/' + b.item_id }, b.name), h('div', { class: 'muted small' }, 'Batch ' + b.batch_no + ' · ' + b.qty + ' left')), h('span', { class: 'badge ' + (daysTo(b.expiry) <= 7 ? 'bad' : 'warn') }, daysTo(b.expiry) + ' days'))) : h('p', { class: 'muted' }, 'Nothing expires in the next 30 days.'));
    const oldList = d.expired.length ? h('div', { class: 'card' }, h('h2', {}, 'Expired, write off'), d.expired.map((b) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/item/' + b.item_id }, b.name), h('div', { class: 'muted small' }, 'Batch ' + b.batch_no + ' · ' + b.qty + ' left · expired ' + b.expiry)), h('span', { class: 'badge bad' }, 'Expired')))) : null;
    shell('dashboard', [h('div', { class: 'row sp' }, h('h1', {}, 'Stock'), isAdmin() ? h('button', { class: 'btn', onclick: () => itemDialog() }, 'New item') : null), stats, oldList, lowList, expList]);
  }

  function itemDialog(x) {
    let dlg;
    const f = form([h('div', { class: 'grid2' }, field('SKU', 'sku', { value: x && x.sku, required: true, max: 40 }), field('Unit', 'unit', { value: x ? x.unit : 'pcs', max: 20 })),
      field('Name', 'name', { value: x && x.name, required: true, max: 120 }),
      field('Category', 'category', { value: x && x.category, max: 60 }),
      h('div', { class: 'grid2' }, field('Reorder level', 'min_qty', { type: 'number', mode: 'numeric', min: 0, value: x ? x.min_qty : 0 }), field('Unit cost', 'cost', { type: 'number', mode: 'decimal', step: '0.01', min: 0, value: x ? (x.cost / 100).toFixed(2) : '' }))],
    async (v) => {
      const body = { sku: v.sku, name: v.name, category: v.category, unit: v.unit, min_qty: Number(v.min_qty || 0), cost: Number(v.cost || 0) };
      if (x) await api('PATCH', '/items/' + x.id, body); else { const r = await api('POST', '/items', body); location.hash = '#/item/' + r.id; }
      dlg.close(); toast('Saved'); render();
    }, 'Save', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal(x ? 'Edit item' : 'New item', f);
  }

  async function viewItems() {
    const q = h('input', { type: 'search', placeholder: 'Search name, SKU, category', 'aria-label': 'Search', class: 'grow' });
    const low = h('input', { type: 'checkbox', id: 'low', style: 'width:auto;min-height:0' });
    const list = h('div', { class: 'card' });
    async function load() {
      const p = new URLSearchParams(); if (q.value.trim()) p.set('q', q.value.trim()); if (low.checked) p.set('low', '1');
      const r = await api('GET', '/items?' + p);
      list.replaceChildren(...(r.items.length ? r.items.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/item/' + x.id }, x.name), h('div', { class: 'muted small' }, [x.sku, x.category, x.next_expiry && 'next expiry ' + x.next_expiry].filter(Boolean).join(' · '))),
        x.usable < x.min_qty ? h('span', { class: 'badge bad' }, 'Low') : null, h('div', { class: 'num' }, x.on_hand + ' ' + x.unit))) : [h('p', { class: 'muted' }, 'No items yet.')]));
    }
    let t; const go = () => { clearTimeout(t); t = setTimeout(() => load().catch((e) => toast(e.message)), 200); };
    q.addEventListener('input', go); low.addEventListener('change', go);
    shell('items', [h('div', { class: 'row sp' }, h('h1', {}, 'Items'), isAdmin() ? h('button', { class: 'btn', onclick: () => itemDialog() }, 'New item') : null), h('div', { class: 'row', style: 'margin-bottom:12px' }, q, low, h('label', { for: 'low', style: 'margin:0' }, 'Low stock only')), list]);
    await load();
  }

  async function viewItem(id) {
    const r = await api('GET', '/items/' + id);
    const x = r.item;
    const info = h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('div', {}, h('h1', { style: 'margin-bottom:4px' }, x.name), h('div', { class: 'muted' }, [x.sku, x.category, 'cost ' + money(x.cost) + ' per ' + x.unit].filter(Boolean).join(' · '))), x.usable < x.min_qty ? h('span', { class: 'badge bad' }, 'Low stock') : h('span', { class: 'badge ok' }, 'OK')),
      h('div', { class: 'stats', style: 'margin-top:12px' }, stat(x.on_hand, 'On hand'), stat(x.usable, 'Usable'), stat(x.min_qty, 'Reorder level')),
      !x.active ? h('p', { class: 'muted' }, 'Archived item.') : null,
      x.active && canWrite() ? h('div', { class: 'actions', style: 'margin-top:12px' }, h('button', { class: 'btn sm', onclick: () => moveDialog(x, 'receive') }, 'Receive stock'), h('button', { class: 'btn sm alt', onclick: () => moveDialog(x, 'use') }, 'Use stock'),
        isAdmin() ? [h('button', { class: 'btn sm alt', onclick: () => moveDialog(x, 'waste') }, 'Write off'), h('button', { class: 'btn sm alt', onclick: () => itemDialog(x) }, 'Edit'), h('button', { class: 'btn sm danger', onclick: async () => { if (!confirm('Archive this item?')) return; try { await api('PATCH', '/items/' + id, { active: false }); location.hash = '#/items'; } catch (e) { toast(e.message); } } }, 'Archive')] : null) : null);
    const batches = h('div', { class: 'card' }, h('h2', {}, 'Batches'), r.batches.filter((b) => b.qty > 0 || isAdmin()).length ? r.batches.filter((b) => b.qty > 0).map((b) => {
      const dt = b.expiry ? daysTo(b.expiry) : null;
      return h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, 'Batch ' + b.batch_no), h('div', { class: 'muted small' }, b.expiry ? 'Expires ' + b.expiry : 'No expiry date')),
        dt !== null && dt < 0 ? h('span', { class: 'badge bad' }, 'Expired') : dt !== null && dt <= 30 ? h('span', { class: 'badge warn' }, dt + ' days') : null, h('div', { class: 'num' }, b.qty),
        isAdmin() && x.active ? h('button', { class: 'btn sm alt', onclick: () => countDialog(b) }, 'Count') : null);
    }) : h('p', { class: 'muted' }, 'No stock on the shelf.'));
    const moves = h('div', { class: 'card' }, h('h2', {}, 'History'), r.moves.length ? r.moves.map((m) => h('div', { class: 'item small' }, h('div', { class: 'main' }, h('span', { class: 'badge ' + TYPE[m.type][1] }, TYPE[m.type][0]), ' ' + [m.batch_no && 'batch ' + m.batch_no, m.reason, m.by_name].filter(Boolean).join(' · '), h('div', { class: 'muted' }, when(m.ts))), h('div', { class: 'num' }, (m.qty > 0 ? '+' : '') + m.qty))) : h('p', { class: 'muted' }, 'No movements yet.'));
    shell('items', [h('p', {}, h('a', { href: '#/items' }, 'All items')), info, batches, moves]);
  }
  function moveDialog(x, kind) {
    let dlg;
    const titles = { receive: 'Receive stock', use: 'Use stock', waste: 'Write off stock' };
    const f = form([field('Quantity (' + x.unit + ')', 'qty', { type: 'number', mode: 'numeric', min: 1, required: true }),
      kind === 'receive' ? h('div', { class: 'grid2' }, field('Batch number', 'batch_no', { required: true, max: 40 }), field('Expiry date', 'expiry', { type: 'date' })) : null,
      field(kind === 'waste' ? 'Reason' : 'Note (optional)', 'reason', { max: 200, required: kind === 'waste' }),
      kind === 'use' ? h('p', { class: 'muted small' }, 'Takes from the batch that expires first. ' + x.usable + ' usable.') : null],
    async (v) => {
      const body = { qty: Number(v.qty), reason: v.reason };
      if (kind === 'receive') { body.batch_no = v.batch_no; body.expiry = v.expiry; }
      await api('POST', '/items/' + x.id + '/' + kind, body); dlg.close(); toast('Saved'); render();
    }, 'Save', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal(titles[kind], f);
  }
  function countDialog(b) {
    let dlg;
    const f = form([field('Counted quantity (system says ' + b.qty + ')', 'counted', { type: 'number', mode: 'numeric', min: 0, required: true, value: b.qty }), field('Reason', 'reason', { required: true, max: 200 })],
      async (v) => { await api('POST', '/batches/' + b.id + '/count', { counted: Number(v.counted), reason: v.reason }); dlg.close(); toast('Saved'); render(); }, 'Save', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal('Count batch ' + b.batch_no, f);
  }

  async function viewLog() {
    const sel = h('select', { 'aria-label': 'Type' }, h('option', { value: '' }, 'All movements'), Object.keys(TYPE).map((k) => h('option', { value: k }, TYPE[k][0])));
    const list = h('div', { class: 'card' });
    async function load() {
      const r = await api('GET', '/movements' + (sel.value ? '?type=' + sel.value : ''));
      list.replaceChildren(...(r.movements.length ? r.movements.map((m) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/item/' + m.item_id }, m.item_name), h('div', { class: 'muted small' }, [m.batch_no && 'batch ' + m.batch_no, m.reason, m.by_name, when(m.ts)].filter(Boolean).join(' · '))), h('span', { class: 'badge ' + TYPE[m.type][1] }, TYPE[m.type][0]), h('div', { class: 'num' }, (m.qty > 0 ? '+' : '') + m.qty))) : [h('p', { class: 'muted' }, 'Nothing logged.')]));
    }
    sel.addEventListener('change', () => load().catch((e) => toast(e.message)));
    shell('log', [h('h1', {}, 'Movement log'), h('div', { class: 'row', style: 'margin-bottom:12px' }, sel), list]);
    await load();
  }

  async function viewTeam() {
    const [u, a] = await Promise.all([api('GET', '/users'), api('GET', '/audit')]);
    const rows = u.users.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, x.name), h('div', { class: 'muted small' }, x.username + ' · ' + x.role)), x.active ? null : h('span', { class: 'badge bad' }, 'Disabled'), h('div', { class: 'actions' }, h('button', { class: 'btn sm alt', onclick: () => userDialog(x) }, 'Edit'))));
    const log = h('div', { class: 'card' }, h('h2', {}, 'Recent activity'), a.audit.slice(0, 40).map((e) => h('div', { class: 'item small' }, h('div', { class: 'main' }, (e.username || 'system') + ' ' + e.action + ' ' + e.entity + (e.entity_id ? ' #' + e.entity_id : ''), e.detail ? h('span', { class: 'muted' }, ' · ' + e.detail) : null), h('div', { class: 'muted' }, e.ts.slice(0, 16).replace('T', ' ')))));
    shell('team', [h('div', { class: 'row sp' }, h('h1', {}, 'Team'), h('button', { class: 'btn', onclick: () => userDialog() }, 'Add user')), h('div', { class: 'card' }, rows), log]);
  }
  function userDialog(x) {
    let dlg;
    const f = form([field('Name', 'name', { value: x && x.name, required: true, max: 80 }), x ? null : field('Username', 'username', { required: true, max: 40 }),
      field('Role', 'role', { options: [['staff', 'Staff'], ['viewer', 'Viewer (read only)'], ['admin', 'Admin']], value: x ? x.role : 'staff' }),
      x ? field('Status', 'active', { options: [['1', 'Active'], ['0', 'Disabled']], value: x.active ? '1' : '0' }) : null,
      field(x ? 'New password (leave empty to keep)' : 'Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' })],
    async (v) => {
      if (x) { const body = { name: v.name, role: v.role, active: v.active === '1' }; if (v.password) body.password = v.password; await api('PATCH', '/users/' + x.id, body); } else await api('POST', '/users', v);
      dlg.close(); toast('Saved'); render();
    }, 'Save', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal(x ? 'Edit user' : 'Add user', f);
  }

  function viewAccount() {
    const u = session.user;
    const pw = form([field('Current password', 'current_password', { type: 'password', auto: 'current-password' }), field('New password (8+ characters)', 'new_password', { type: 'password', auto: 'new-password' })],
      async (v) => { await api('POST', '/password', v); toast('Password changed'); pw.reset(); }, 'Change password');
    const dl = (kind) => h('button', { class: 'btn alt', onclick: async () => {
      try { const res = await api('GET', '/export/' + kind, undefined, true); const blob = await res.blob(); const a = h('a', { href: URL.createObjectURL(blob), download: 'clinic-stock-' + kind + '.csv' }); document.body.append(a); a.click(); a.remove(); } catch (e) { toast(e.message); }
    } }, kind[0].toUpperCase() + kind.slice(1));
    shell('account', [h('h1', {}, 'Account'), h('div', { class: 'card' }, h('p', {}, u.name + ' · ' + u.role + ' · ' + u.username)), h('div', { class: 'card' }, h('h2', {}, 'Change password'), pw),
      h('div', { class: 'card' }, h('h2', {}, 'Export CSV'), h('div', { class: 'row' }, dl('items'), dl('batches'), u.role !== 'viewer' ? dl('movements') : null)),
      h('button', { class: 'btn danger', onclick: () => { save(null); render(); } }, 'Sign out')]);
  }

  // ---------- router ----------
  let busy = 0;
  async function render() {
    const n = ++busy;
    document.querySelectorAll('dialog').forEach((d) => d.close());
    if (!session) return authScreen();
    const parts = (location.hash.replace(/^#\//, '') || 'dashboard').split('/');
    try {
      switch (parts[0]) {
        case 'items': await viewItems(); break;
        case 'item': await viewItem(parts[1]); break;
        case 'log': await viewLog(); break;
        case 'team': if (session.user.role !== 'admin') throw new Error('Not available for your role'); await viewTeam(); break;
        case 'account': viewAccount(); break;
        default: await viewDashboard();
      }
    } catch (e) {
      if (n !== busy || !session) return;
      shell('dashboard', [h('div', { class: 'err' }, e.message), h('a', { href: '#/dashboard' }, 'Back to stock')]);
    }
  }
  window.addEventListener('hashchange', render);
  render();
})();
