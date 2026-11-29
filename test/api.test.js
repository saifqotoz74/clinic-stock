'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../lib/app');
const { createSqlite } = require('../lib/db-sqlite');

async function setup() {
  const db = createSqlite(':memory:');
  const app = createApp(db, { secret: 'test-secret-test-secret' });
  const call = async (method, path, body, token, query) => {
    const r = await app.handle({ method, path, body, query: query || {}, headers: token ? { authorization: 'Bearer ' + token } : {} });
    return { status: r.status, body: r.json, text: r.text, headers: r.headers };
  };
  const admin = (await call('POST', '/api/setup', { name: 'Admin', username: 'admin', password: 'admin-pass-1' })).body.token;
  const mk = async (username, role) => {
    const r = await call('POST', '/api/users', { username, name: username, role, password: 'password-' + username }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { id: r.body.id, token: (await call('POST', '/api/login', { username, password: 'password-' + username })).body.token };
  };
  return { db, call, admin, s: await mk('nurse', 'staff'), v: await mk('viewer1', 'viewer') };
}
const day = (n) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);
const item = (o) => Object.assign({ sku: 'gl-m', name: 'Gloves M', category: 'Consumables', unit: 'box', min_qty: 10, cost: 3.5 }, o);
async function withItem(ctx, o) { const r = await ctx.call('POST', '/api/items', item(o), ctx.admin); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; }

test('setup, login, lockout, auth required', async () => {
  const { call } = await setup();
  assert.equal((await call('GET', '/api/items')).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'bad' + i })).status, 401);
  assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'admin-pass-1' })).status, 429);
  assert.equal((await call('POST', '/api/setup', { name: 'X', username: 'xxx', password: 'password-x' })).status, 409);
});

test('only admin creates items; sku is unique and upper-cased', async () => {
  const ctx = await setup();
  assert.equal((await ctx.call('POST', '/api/items', item(), ctx.s.token)).status, 403);
  assert.equal((await ctx.call('POST', '/api/items', item(), ctx.v.token)).status, 403);
  const id = await withItem(ctx);
  assert.equal((await ctx.call('POST', '/api/items', item({ name: 'Other' }), ctx.admin)).status, 409);
  const g = (await ctx.call('GET', '/api/items/' + id, null, ctx.v.token)).body;
  assert.equal(g.item.sku, 'GL-M');
  assert.equal(g.item.cost, 350);
  assert.equal((await ctx.call('POST', '/api/items', item({ sku: 'x', name: '' }), ctx.admin)).status, 400);
  assert.equal((await ctx.call('POST', '/api/items', item({ sku: 'x2', min_qty: -1 }), ctx.admin)).status, 400);
});

test('receive adds a batch; same batch and expiry merges; expired batch is refused', async () => {
  const ctx = await setup(); const id = await withItem(ctx);
  assert.equal((await ctx.call('POST', `/api/items/${id}/receive`, { qty: 20, batch_no: 'A1', expiry: day(90) }, ctx.v.token)).status, 403);
  assert.equal((await ctx.call('POST', `/api/items/${id}/receive`, { qty: 20, batch_no: 'A1', expiry: day(90) }, ctx.s.token)).status, 200);
  assert.equal((await ctx.call('POST', `/api/items/${id}/receive`, { qty: 5, batch_no: 'A1', expiry: day(90) }, ctx.s.token)).status, 200);
  assert.equal((await ctx.call('POST', `/api/items/${id}/receive`, { qty: 5, batch_no: 'B1', expiry: day(-1) }, ctx.s.token)).status, 400);
  assert.equal((await ctx.call('POST', `/api/items/${id}/receive`, { qty: 0, batch_no: 'B1' }, ctx.s.token)).status, 400);
  assert.equal((await ctx.call('POST', `/api/items/${id}/receive`, { qty: 1 }, ctx.s.token)).status, 400);
  const g = (await ctx.call('GET', '/api/items/' + id, null, ctx.s.token)).body;
  assert.equal(g.batches.length, 1);
  assert.equal(g.item.on_hand, 25);
});

test('use takes the batch that expires first and never goes below zero', async () => {
  const ctx = await setup(); const id = await withItem(ctx);
  await ctx.call('POST', `/api/items/${id}/receive`, { qty: 10, batch_no: 'LATE', expiry: day(200) }, ctx.s.token);
  await ctx.call('POST', `/api/items/${id}/receive`, { qty: 10, batch_no: 'SOON', expiry: day(20) }, ctx.s.token);
  await ctx.call('POST', `/api/items/${id}/receive`, { qty: 4, batch_no: 'NOEXP' }, ctx.s.token);
  const u = await ctx.call('POST', `/api/items/${id}/use`, { qty: 12 }, ctx.s.token);
  assert.equal(u.status, 200);
  const g = (await ctx.call('GET', '/api/items/' + id, null, ctx.s.token)).body;
  const by = Object.fromEntries(g.batches.map((b) => [b.batch_no, b.qty]));
  assert.deepEqual(by, { SOON: 0, LATE: 8, NOEXP: 4 });
  assert.equal(g.moves.filter((m) => m.type === 'use').reduce((s, m) => s + m.qty, 0), -12);
  const over = await ctx.call('POST', `/api/items/${id}/use`, { qty: 13 }, ctx.s.token);
  assert.equal(over.status, 409);
  assert.match(over.body.error, /12/);
  assert.equal((await ctx.call('GET', '/api/items/' + id, null, ctx.s.token)).body.item.on_hand, 12, 'failed use changes nothing');
  assert.equal((await ctx.call('POST', `/api/items/${id}/use`, { qty: 1 }, ctx.v.token)).status, 403);
  assert.equal((await ctx.call('POST', `/api/items/${id}/use`, { qty: 1.5 }, ctx.s.token)).status, 400);
});

test('expired stock cannot be used, only written off by admin with a reason', async () => {
  const ctx = await setup(); const id = await withItem(ctx);
  await ctx.call('POST', `/api/items/${id}/receive`, { qty: 5, batch_no: 'FRESH', expiry: day(60) }, ctx.s.token);
  await ctx.db.query("INSERT INTO batches(item_id,batch_no,expiry,qty,received_at) VALUES (?,?,?,?,?)", [id, 'OLD', day(-3), 6, new Date().toISOString()]);
  let g = (await ctx.call('GET', '/api/items/' + id, null, ctx.s.token)).body;
  assert.equal(g.item.on_hand, 11); assert.equal(g.item.usable, 5);
  const d = (await ctx.call('GET', '/api/dashboard', null, ctx.s.token)).body;
  assert.equal(d.expired.length, 1);
  const bad = await ctx.call('POST', `/api/items/${id}/use`, { qty: 6 }, ctx.s.token);
  assert.equal(bad.status, 409, 'only 5 usable');
  assert.equal((await ctx.call('POST', `/api/items/${id}/use`, { qty: 5 }, ctx.s.token)).status, 200);
  assert.equal((await ctx.call('POST', `/api/items/${id}/waste`, { qty: 6, reason: 'expired' }, ctx.s.token)).status, 403);
  assert.equal((await ctx.call('POST', `/api/items/${id}/waste`, { qty: 6 }, ctx.admin)).status, 400, 'reason required');
  assert.equal((await ctx.call('POST', `/api/items/${id}/waste`, { qty: 6, reason: 'expired' }, ctx.admin)).status, 200);
  g = (await ctx.call('GET', '/api/items/' + id, null, ctx.s.token)).body;
  assert.equal(g.item.on_hand, 0);
});

test('stock count adjusts a batch, needs admin and a reason, and is logged', async () => {
  const ctx = await setup(); const id = await withItem(ctx);
  await ctx.call('POST', `/api/items/${id}/receive`, { qty: 10, batch_no: 'A' }, ctx.s.token);
  const bid = (await ctx.call('GET', '/api/items/' + id, null, ctx.s.token)).body.batches[0].id;
  assert.equal((await ctx.call('POST', `/api/batches/${bid}/count`, { counted: 7, reason: 'recount' }, ctx.s.token)).status, 403);
  assert.equal((await ctx.call('POST', `/api/batches/${bid}/count`, { counted: 7 }, ctx.admin)).status, 400);
  assert.equal((await ctx.call('POST', `/api/batches/${bid}/count`, { counted: -1, reason: 'x' }, ctx.admin)).status, 400);
  const r = await ctx.call('POST', `/api/batches/${bid}/count`, { counted: 7, reason: 'recount' }, ctx.admin);
  assert.equal(r.body.diff, -3);
  const m = (await ctx.call('GET', '/api/movements', null, ctx.v.token, { type: 'adjust' })).body.movements;
  assert.equal(m.length, 1); assert.equal(m[0].qty, -3);
});

test('dashboard shows low stock, expiring and stock value', async () => {
  const ctx = await setup();
  const a = await withItem(ctx, { sku: 'A', name: 'A item', min_qty: 10, cost: 2 });
  const b = await withItem(ctx, { sku: 'B', name: 'B item', min_qty: 1, cost: 10 });
  await ctx.call('POST', `/api/items/${a}/receive`, { qty: 4, batch_no: 'X', expiry: day(10) }, ctx.s.token);
  await ctx.call('POST', `/api/items/${b}/receive`, { qty: 5, batch_no: 'Y', expiry: day(100) }, ctx.s.token);
  const d = (await ctx.call('GET', '/api/dashboard', null, ctx.v.token)).body;
  assert.deepEqual(d.low.map((x) => x.sku), ['A']);
  assert.equal(d.expiring.length, 1);
  assert.equal(d.stock_value, 4 * 200 + 5 * 1000);
  const low = (await ctx.call('GET', '/api/items', null, ctx.v.token, { low: '1' })).body.items;
  assert.deepEqual(low.map((x) => x.sku), ['A']);
});

test('export csv: viewers get items but not the movement log; formulas are neutralised', async () => {
  const ctx = await setup();
  const id = await withItem(ctx, { sku: 'F1', name: '=HYPERLINK("x")' });
  await ctx.call('POST', `/api/items/${id}/receive`, { qty: 3, batch_no: 'A' }, ctx.s.token);
  const e = await ctx.call('GET', '/api/export/items', null, ctx.v.token);
  assert.equal(e.status, 200);
  assert.match(e.headers['content-type'], /text\/csv/);
  assert.ok(e.text.includes("'=HYPERLINK"));
  assert.ok(e.text.includes('3.50'));
  assert.equal((await ctx.call('GET', '/api/export/movements', null, ctx.v.token)).status, 403);
  assert.equal((await ctx.call('GET', '/api/export/movements', null, ctx.s.token)).status, 200);
  assert.equal((await ctx.call('GET', '/api/export/nope', null, ctx.s.token)).status, 404);
});

test('archived items cannot be moved; users: last admin protected, disabled user locked out', async () => {
  const ctx = await setup(); const id = await withItem(ctx);
  await ctx.call('PATCH', '/api/items/' + id, { active: false }, ctx.admin);
  assert.equal((await ctx.call('POST', `/api/items/${id}/receive`, { qty: 1, batch_no: 'A' }, ctx.s.token)).status, 409);
  assert.equal((await ctx.call('GET', '/api/items', null, ctx.s.token)).body.items.length, 0);
  const me = (await ctx.call('GET', '/api/me', null, ctx.admin)).body;
  assert.equal((await ctx.call('PATCH', '/api/users/' + me.id, { role: 'viewer' }, ctx.admin)).status, 409);
  await ctx.call('PATCH', '/api/users/' + ctx.s.id, { active: false }, ctx.admin);
  assert.equal((await ctx.call('GET', '/api/items', null, ctx.s.token)).status, 401);
  assert.equal((await ctx.call('GET', '/api/audit', null, ctx.s.token)).status, 401);
  assert.equal((await ctx.call('GET', '/api/audit', null, ctx.v.token)).status, 403);
});
