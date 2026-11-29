'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const SCHEMA = require('./schema');
const pbkdf2 = promisify(crypto.pbkdf2);

const ITER = 120000;
const SESSION_HOURS = 12;
const ROLES = ['admin', 'staff', 'viewer'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);

// ---------- helpers ----------
const nowIso = () => new Date().toISOString();
function b64u(buf) { return Buffer.from(buf).toString('base64url'); }

async function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const h = await pbkdf2(pw, salt, ITER, 32, 'sha256');
  return ['pbkdf2', ITER, salt.toString('base64'), h.toString('base64')].join('$');
}
async function checkPw(pw, stored) {
  const [kind, it, salt, hash] = String(stored).split('$');
  if (kind !== 'pbkdf2') return false;
  const h = await pbkdf2(pw, Buffer.from(salt, 'base64'), Number(it), 32, 'sha256');
  const a = Buffer.from(hash, 'base64');
  return a.length === h.length && crypto.timingSafeEqual(a, h);
}
function sign(secret, payload) {
  const body = b64u(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + mac;
}
function verify(secret, token) {
  if (typeof token !== 'string') return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}

function str(v, name, { max = 200, required = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(name + ' must be text');
  v = v.trim();
  if (required && !v) throw bad(name + ' is required');
  if (v.length > max) throw bad(name + ' is too long');
  return v;
}
function int(v, name, { min = 0, max = 1e9, required = true } = {}) {
  if (v === undefined || v === null || v === '') { if (required) throw bad(name + ' is required'); return null; }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(name + ' is invalid');
  return n;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function date(v, name, required = true) {
  if (!v && !required) return '';
  if (typeof v !== 'string' || !DATE_RE.test(v) || isNaN(Date.parse(v + 'T00:00:00Z'))) throw bad(name + ' must be YYYY-MM-DD');
  return v;
}
function addMinutes(local, minutes) {
  const d = new Date(local + ':00Z');
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // block spreadsheet formula injection
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(cols, rows) {
  return '\ufeff' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
}
const money = (c) => (c / 100).toFixed(2);

function need(user, roles) {
  if (!user) throw new HttpError(401, 'Sign in required');
  if (!roles.includes(user.role)) throw new HttpError(403, 'Your role cannot do this');
}

// ---------- app ----------
function createApp(db, { secret }) {
  if (!secret || secret.length < 16) throw new Error('SESSION_SECRET must be at least 16 characters');
  let ready = null;
  const init = () => (ready ||= (async () => { for (const s of SCHEMA) await db.query(s); })().catch((e) => { ready = null; throw e; }));

  async function audit(user, action, entity, entityId, detail = '') {
    try { await db.query('INSERT INTO audit(ts,user_id,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)', [nowIso(), user ? user.id : null, action, entity, entityId, detail]); } catch { /* audit must not break the request */ }
  }
  const one = async (sql, args) => (await db.query(sql, args)).rows[0] || null;

  async function authenticate(headers) {
    const h = headers.authorization || headers.Authorization || '';
    const m = /^Bearer (.+)$/.exec(h);
    if (!m) return null;
    const p = verify(secret, m[1]);
    if (!p) return null;
    const u = await one('SELECT id, username, name, role, active FROM users WHERE id = ?', [p.uid]);
    if (!u || !u.active) return null;
    return u;
  }
  const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: !!u.active });
  const sessionFor = (u) => ({ token: sign(secret, { uid: u.id, exp: Date.now() + SESSION_HOURS * 3600e3 }), user: publicUser(u) });

  function validatePassword(pw) {
    if (typeof pw !== 'string' || pw.length < 8) throw bad('Password must be at least 8 characters');
    if (pw.length > 200) throw bad('Password is too long');
  }
  function validateUsername(u) {
    u = str(u, 'username', { required: true, max: 40 }).toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(u)) throw bad('Username: 3 to 40 letters, numbers, dot, dash or underscore');
    return u;
  }

  const routes = [];
  const route = (method, pattern, roles, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), roles, fn });

  // ----- public -----
  route('GET', '/health', null, async () => ({ ok: true }));
  route('GET', '/setup-status', null, async () => {
    const r = await one('SELECT COUNT(*) AS n FROM users');
    return { needs_setup: r.n === 0 };
  });
  route('POST', '/setup', null, async ({ body }) => {
    const name = str(body.name, 'name', { required: true, max: 80 });
    const username = validateUsername(body.username);
    validatePassword(body.password);
    const pw = await hashPw(body.password);
    const r = await db.query(
      "INSERT INTO users(username,name,role,pw,active,created_at) SELECT ?,?,'admin',?,1,? WHERE NOT EXISTS (SELECT 1 FROM users)",
      [username, name, pw, nowIso()]);
    if (!r.changes) throw new HttpError(409, 'Setup is already done');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    await audit(u, 'setup', 'user', u.id);
    return sessionFor(u);
  });
  route('POST', '/login', null, async ({ body }) => {
    const username = str(body.username, 'username', { required: true, max: 40 }).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const att = await one('SELECT * FROM login_attempts WHERE username = ?', [username]);
    if (att && att.locked_until && att.locked_until > nowIso()) throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    // run the hash even for unknown users so timing does not reveal them
    const ok = u ? await checkPw(password, u.pw) : (await checkPw(password, 'pbkdf2$1000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), false);
    if (!ok || !u.active) {
      const fails = (att ? att.fails : 0) + 1;
      const lock = fails >= 5 ? new Date(Date.now() + 10 * 60e3).toISOString() : '';
      await db.query('INSERT INTO login_attempts(username,fails,locked_until) VALUES (?,?,?) ON CONFLICT(username) DO UPDATE SET fails=excluded.fails, locked_until=excluded.locked_until', [username, lock ? 0 : fails, lock]);
      throw new HttpError(401, 'Wrong username or password');
    }
    await db.query('DELETE FROM login_attempts WHERE username = ?', [username]);
    await audit(u, 'login', 'user', u.id);
    return sessionFor(u);
  });

  // ----- any signed in user -----
  const ALL = ROLES;
  route('GET', '/me', ALL, async ({ user }) => publicUser(user));
  route('POST', '/password', ALL, async ({ user, body }) => {
    validatePassword(body.new_password);
    const u = await one('SELECT * FROM users WHERE id = ?', [user.id]);
    if (!(await checkPw(String(body.current_password || ''), u.pw))) throw new HttpError(403, 'Current password is wrong');
    await db.query('UPDATE users SET pw = ? WHERE id = ?', [await hashPw(body.new_password), user.id]);
    await audit(user, 'password_change', 'user', user.id);
    return { ok: true };
  });

  // ----- users (admin) -----
  route('GET', '/users', ['admin'], async () => ({ users: (await db.query('SELECT id, username, name, role, active, created_at FROM users ORDER BY name')).rows }));
  route('POST', '/users', ['admin'], async ({ user, body }) => {
    const username = validateUsername(body.username);
    const name = str(body.name, 'name', { required: true, max: 80 });
    if (!ROLES.includes(body.role)) throw bad('role is invalid');
    validatePassword(body.password);
    try {
      const r = await db.query('INSERT INTO users(username,name,role,pw,active,created_at) VALUES (?,?,?,?,1,?)', [username, name, body.role, await hashPw(body.password), nowIso()]);
      await audit(user, 'create', 'user', r.lastId, username + ' as ' + body.role);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'That username is taken'); throw e; }
  });
  route('PATCH', '/users/:id', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const target = await one('SELECT * FROM users WHERE id = ?', [id]);
    if (!target) throw new HttpError(404, 'User not found');
    const sets = [], args = [];
    if (body.name !== undefined) { sets.push('name = ?'); args.push(str(body.name, 'name', { required: true, max: 80 })); }
    if (body.role !== undefined) { if (!ROLES.includes(body.role)) throw bad('role is invalid'); sets.push('role = ?'); args.push(body.role); }
    if (body.active !== undefined) { sets.push('active = ?'); args.push(body.active ? 1 : 0); }
    if (body.password !== undefined) { validatePassword(body.password); sets.push('pw = ?'); args.push(await hashPw(body.password)); }
    if (!sets.length) throw bad('Nothing to change');
    // never lock the clinic out: keep at least one active admin
    const demotes = (body.role !== undefined && body.role !== 'admin') || body.active === false || body.active === 0;
    if (target.role === 'admin' && target.active && demotes) {
      const r = await one("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND active=1 AND id <> ?", [id]);
      if (r.n === 0) throw new HttpError(409, 'There must be at least one active admin');
    }
    await db.query('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', [...args, id]);
    await audit(user, 'update', 'user', id, Object.keys(body).filter((k) => k !== 'password').join(',') + (body.password ? ',password' : ''));
    return { ok: true };
  });


  // ----- items -----
  const ITEM_SQL = `SELECT i.*, COALESCE((SELECT SUM(b.qty) FROM batches b WHERE b.item_id=i.id),0) AS on_hand,
    COALESCE((SELECT SUM(b.qty) FROM batches b WHERE b.item_id=i.id AND b.qty>0 AND (b.expiry='' OR b.expiry >= ?)),0) AS usable,
    (SELECT MIN(b.expiry) FROM batches b WHERE b.item_id=i.id AND b.qty>0 AND b.expiry<>'' AND b.expiry >= ?) AS next_expiry FROM items i`;
  const todayUtc = () => new Date().toISOString().slice(0, 10);
  const WRITE = ['admin', 'staff'];
  function itemFields(b) {
    const cost = Math.round(Number(b.cost || 0) * 100);
    if (!Number.isFinite(cost) || cost < 0 || cost > 1e10) throw bad('cost is invalid');
    return {
      sku: str(b.sku, 'sku', { required: true, max: 40 }).toUpperCase(),
      name: str(b.name, 'name', { required: true, max: 120 }),
      category: str(b.category, 'category', { max: 60 }),
      unit: str(b.unit, 'unit', { max: 20 }) || 'pcs',
      min_qty: int(b.min_qty === undefined || b.min_qty === '' ? 0 : b.min_qty, 'minimum', { min: 0, max: 1e7 }),
      cost
    };
  }
  route('GET', '/items', ALL, async ({ query }) => {
    const t = todayUtc();
    const where = ['i.active = 1'], args = [t, t];
    const q = str(query.q || '', 'q', { max: 80 });
    if (q) { const like = '%' + q.replace(/[%_\\]/g, (c) => '\\' + c) + '%'; where.push("(i.name LIKE ? ESCAPE '\\' OR i.sku LIKE ? ESCAPE '\\' OR i.category LIKE ? ESCAPE '\\')"); args.push(like, like, like); }
    if (query.low) where.push('(SELECT COALESCE(SUM(b.qty),0) FROM batches b WHERE b.item_id=i.id AND (b.expiry=\'\' OR b.expiry >= \'' + t + '\')) < i.min_qty');
    const r = await db.query(ITEM_SQL + ' WHERE ' + where.join(' AND ') + ' ORDER BY i.name LIMIT 500', args);
    return { items: r.rows };
  });
  route('POST', '/items', ['admin'], async ({ user, body }) => {
    const f = itemFields(body);
    try {
      const r = await db.query('INSERT INTO items(sku,name,category,unit,min_qty,cost,active,created_at) VALUES (?,?,?,?,?,?,1,?)', [f.sku, f.name, f.category, f.unit, f.min_qty, f.cost, nowIso()]);
      await audit(user, 'create', 'item', r.lastId, f.sku);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'An item with this SKU already exists'); throw e; }
  });
  route('GET', '/items/:id', ALL, async ({ params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const t = todayUtc();
    const item = await one(ITEM_SQL + ' WHERE i.id = ?', [t, t, id]);
    if (!item) throw new HttpError(404, 'Item not found');
    const batches = (await db.query('SELECT * FROM batches WHERE item_id = ? ORDER BY (expiry=\'\'), expiry, id', [id])).rows;
    const moves = (await db.query('SELECT m.*, u.name AS by_name, b.batch_no FROM movements m LEFT JOIN users u ON u.id=m.user_id LEFT JOIN batches b ON b.id=m.batch_id WHERE m.item_id = ? ORDER BY m.id DESC LIMIT 100', [id])).rows;
    return { item, batches, moves };
  });
  route('PATCH', '/items/:id', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const it = await one('SELECT * FROM items WHERE id = ?', [id]);
    if (!it) throw new HttpError(404, 'Item not found');
    const sets = [], args = [];
    if (body.active !== undefined) { sets.push('active = ?'); args.push(body.active ? 1 : 0); }
    if (['sku', 'name', 'category', 'unit', 'min_qty', 'cost'].some((k) => body[k] !== undefined)) {
      const f = itemFields({ sku: body.sku ?? it.sku, name: body.name ?? it.name, category: body.category ?? it.category, unit: body.unit ?? it.unit, min_qty: body.min_qty ?? it.min_qty, cost: body.cost ?? it.cost / 100 });
      sets.push('sku=?', 'name=?', 'category=?', 'unit=?', 'min_qty=?', 'cost=?'); args.push(f.sku, f.name, f.category, f.unit, f.min_qty, f.cost);
    }
    if (!sets.length) throw bad('Nothing to change');
    try { await db.query('UPDATE items SET ' + sets.join(', ') + ' WHERE id = ?', [...args, id]); }
    catch (e) { if (e.unique) throw new HttpError(409, 'An item with this SKU already exists'); throw e; }
    await audit(user, 'update', 'item', id, Object.keys(body).join(','));
    return { ok: true };
  });

  // ----- stock movements -----
  async function activeItem(id) {
    const it = await one('SELECT * FROM items WHERE id = ?', [id]);
    if (!it) throw new HttpError(404, 'Item not found');
    if (!it.active) throw new HttpError(409, 'This item is archived');
    return it;
  }
  route('POST', '/items/:id/receive', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    await activeItem(id);
    const qty = int(body.qty, 'quantity', { min: 1, max: 1e7 });
    const batchNo = str(body.batch_no, 'batch number', { required: true, max: 40 });
    const expiry = date(body.expiry, 'expiry', false);
    if (expiry && expiry < todayUtc()) throw bad('This batch is already expired');
    const t = nowIso();
    const ex = await one('SELECT id FROM batches WHERE item_id = ? AND batch_no = ? AND expiry = ?', [id, batchNo, expiry]);
    let batchId;
    if (ex) { await db.query('UPDATE batches SET qty = qty + ? WHERE id = ?', [qty, ex.id]); batchId = ex.id; }
    else batchId = (await db.query('INSERT INTO batches(item_id,batch_no,expiry,qty,received_at) VALUES (?,?,?,?,?)', [id, batchNo, expiry, qty, t])).lastId;
    const m = await db.query("INSERT INTO movements(item_id,batch_id,type,qty,reason,user_id,ts) VALUES (?,?, 'receive', ?,?,?,?)", [id, batchId, qty, str(body.reason, 'note', { max: 200 }), user.id, t]);
    await audit(user, 'receive', 'item', id, qty + ' in batch ' + batchNo);
    return { batch_id: batchId, movement_id: m.lastId };
  });
  // use or waste: take from the batches that expire first, never from expired ones for "use"
  async function takeStock(user, id, qty, type, reason) {
    const t = todayUtc();
    const usable = type === 'use' ? " AND (expiry='' OR expiry >= ?)" : '';
    const rows = (await db.query("SELECT id, qty FROM batches WHERE item_id = ? AND qty > 0" + usable + " ORDER BY (expiry=''), expiry, id", type === 'use' ? [id, t] : [id])).rows;
    const have = rows.reduce((s, r) => s + r.qty, 0);
    if (have < qty) throw new HttpError(409, 'Not enough stock. ' + have + ' ' + (type === 'use' ? 'usable ' : '') + 'available.');
    let left = qty; const taken = [];
    for (const b of rows) {
      if (left === 0) break;
      const n = Math.min(b.qty, left);
      const r = await db.query('UPDATE batches SET qty = qty - ? WHERE id = ? AND qty >= ?', [n, b.id, n]);
      if (!r.changes) { // someone else took it first: undo what we took and ask to retry
        for (const x of taken) await db.query('UPDATE batches SET qty = qty + ? WHERE id = ?', [x.n, x.id]);
        throw new HttpError(409, 'Stock changed while saving. Please try again.');
      }
      taken.push({ id: b.id, n }); left -= n;
    }
    const ts = nowIso();
    for (const x of taken) await db.query('INSERT INTO movements(item_id,batch_id,type,qty,reason,user_id,ts) VALUES (?,?,?,?,?,?,?)', [id, x.id, type, -x.n, reason, user.id, ts]);
    await audit(user, type, 'item', id, qty + (reason ? ' - ' + reason : ''));
    return { taken };
  }
  route('POST', '/items/:id/use', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 }); await activeItem(id);
    return takeStock(user, id, int(body.qty, 'quantity', { min: 1, max: 1e7 }), 'use', str(body.reason, 'note', { max: 200 }));
  });
  route('POST', '/items/:id/waste', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 }); await activeItem(id);
    return takeStock(user, id, int(body.qty, 'quantity', { min: 1, max: 1e7 }), 'waste', str(body.reason, 'reason', { required: true, max: 200 }));
  });
  route('POST', '/batches/:id/count', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const b = await one('SELECT * FROM batches WHERE id = ?', [id]);
    if (!b) throw new HttpError(404, 'Batch not found');
    const counted = int(body.counted, 'counted quantity', { min: 0, max: 1e7 });
    const reason = str(body.reason, 'reason', { required: true, max: 200 });
    const diff = counted - b.qty;
    if (diff === 0) return { ok: true, diff: 0 };
    const r = await db.query('UPDATE batches SET qty = ? WHERE id = ? AND qty = ?', [counted, id, b.qty]);
    if (!r.changes) throw new HttpError(409, 'Stock changed while saving. Please try again.');
    await db.query("INSERT INTO movements(item_id,batch_id,type,qty,reason,user_id,ts) VALUES (?,?, 'adjust', ?,?,?,?)", [b.item_id, id, diff, reason, user.id, nowIso()]);
    await audit(user, 'adjust', 'batch', id, (diff > 0 ? '+' : '') + diff + ' - ' + reason);
    return { ok: true, diff };
  });
  route('GET', '/movements', ALL, async ({ query }) => {
    const where = [], args = [];
    if (query.type) { if (!['receive', 'use', 'waste', 'adjust'].includes(query.type)) throw bad('type is invalid'); where.push('m.type = ?'); args.push(query.type); }
    const r = await db.query('SELECT m.*, i.name AS item_name, i.sku, u.name AS by_name, b.batch_no FROM movements m JOIN items i ON i.id=m.item_id LEFT JOIN users u ON u.id=m.user_id LEFT JOIN batches b ON b.id=m.batch_id' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY m.id DESC LIMIT 200', args);
    return { movements: r.rows };
  });

  // ----- dashboard, audit, export -----
  route('GET', '/dashboard', ALL, async ({ query }) => {
    const today = date(query.today || todayUtc(), 'today');
    const soon = new Date(Date.parse(today + 'T00:00:00Z') + 30 * 86400e3).toISOString().slice(0, 10);
    const low = (await db.query(`SELECT i.id, i.name, i.sku, i.min_qty, i.unit, COALESCE(SUM(CASE WHEN b.expiry='' OR b.expiry >= ? THEN b.qty ELSE 0 END),0) AS usable
      FROM items i LEFT JOIN batches b ON b.item_id=i.id WHERE i.active=1 GROUP BY i.id HAVING usable < i.min_qty ORDER BY (i.min_qty - usable) DESC LIMIT 50`, [today])).rows;
    const expiring = (await db.query(`SELECT b.id, b.batch_no, b.expiry, b.qty, i.name, i.id AS item_id FROM batches b JOIN items i ON i.id=b.item_id WHERE b.qty>0 AND b.expiry<>'' AND b.expiry >= ? AND b.expiry <= ? AND i.active=1 ORDER BY b.expiry LIMIT 50`, [today, soon])).rows;
    const expired = (await db.query(`SELECT b.id, b.batch_no, b.expiry, b.qty, i.name, i.id AS item_id FROM batches b JOIN items i ON i.id=b.item_id WHERE b.qty>0 AND b.expiry<>'' AND b.expiry < ? ORDER BY b.expiry LIMIT 50`, [today])).rows;
    const val = await one('SELECT COALESCE(SUM(b.qty * i.cost),0) AS v, COUNT(DISTINCT i.id) AS n FROM batches b JOIN items i ON i.id=b.item_id WHERE b.qty>0 AND i.active=1');
    const n = await one('SELECT COUNT(*) AS n FROM items WHERE active=1');
    return { items: n.n, stock_value: val.v, low, expiring, expired };
  });
  route('GET', '/audit', ['admin'], async () => ({ audit: (await db.query('SELECT a.*, u.username FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 200')).rows }));
  const EXPORTS = {
    items: { cols: ['sku', 'name', 'category', 'unit', 'min_qty', 'cost', 'on_hand', 'usable', 'next_expiry'], money: ['cost'], sql: () => [ITEM_SQL + ' WHERE i.active=1 ORDER BY i.sku', [todayUtc(), todayUtc()]] },
    batches: { cols: ['sku', 'name', 'batch_no', 'expiry', 'qty', 'received_at'], sql: () => ['SELECT i.sku, i.name, b.batch_no, b.expiry, b.qty, b.received_at FROM batches b JOIN items i ON i.id=b.item_id WHERE b.qty>0 ORDER BY i.sku, b.expiry', []] },
    movements: { cols: ['id', 'ts', 'sku', 'item_name', 'type', 'qty', 'batch_no', 'reason', 'by_name'], sql: () => ['SELECT m.id, m.ts, i.sku, i.name AS item_name, m.type, m.qty, b.batch_no, m.reason, u.name AS by_name FROM movements m JOIN items i ON i.id=m.item_id LEFT JOIN batches b ON b.id=m.batch_id LEFT JOIN users u ON u.id=m.user_id ORDER BY m.id', []] }
  };
  route('GET', '/export/:kind', ALL, async ({ user, params }) => {
    const e = EXPORTS[params.kind];
    if (!e) throw new HttpError(404, 'Unknown export');
    if (params.kind === 'movements' && user.role === 'viewer') throw new HttpError(403, 'Your role cannot export the movement log');
    const [sql, args] = e.sql();
    const rows = (await db.query(sql, args)).rows;
    if (e.money) rows.forEach((r) => e.money.forEach((k) => { r[k] = money(r[k]); }));
    await audit(user, 'export', params.kind, null, rows.length + ' rows');
    return { csv: toCsv(e.cols, rows), filename: 'clinic-stock-' + params.kind + '-' + todayUtc() + '.csv' };
  });

  // ----- dispatcher -----
  async function handle({ method, path, query = {}, headers = {}, body }) {
    try {
      await init();
      path = path.replace(/^\/api/, '').replace(/\/+$/, '') || '/';
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.re.exec(path);
        if (!m) continue;
        let user = null;
        if (r.roles) { user = await authenticate(headers); need(user, r.roles); }
        if (method !== 'GET' && (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body))) body = {};
        const out = await r.fn({ user, params: m.groups || {}, query, body: body || {} });
        if (out && out.csv !== undefined) return { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="' + out.filename + '"' }, text: out.csv };
        return { status: 200, json: out };
      }
      return { status: 404, json: { error: 'Not found' } };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, json: { error: e.message } };
      console.error('server error', e && e.message);
      return { status: 500, json: { error: 'Server error' } };
    }
  }
  return { handle };
}

module.exports = { createApp, hashPw, checkPw, addMinutes, toCsv };
