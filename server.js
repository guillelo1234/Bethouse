const express = require('express'), crypto = require('crypto'), argon2 = require('argon2'), path = require('path');
const { db, tx, audit } = require('./db');
const PROD = process.env.NODE_ENV === 'production', BASE = process.env.BASE_URL || 'http://localhost:3000';
const app = express(); app.set('trust proxy', 1); app.use(express.json({ limit: '20kb' }));
app.locals.outbox = [];
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const E = (status, message) => Object.assign(new Error(message), { status });
const h = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const q = (sql, ...a) => db.prepare(sql).get(...a), all = (sql, ...a) => db.prepare(sql).all(...a), run = (sql, ...a) => db.prepare(sql).run(...a);
const cents = v => { if (!/^\d+(\.\d{1,2})?$/.test(String(v))) throw E(400, 'Invalid amount'); return Math.round(parseFloat(v) * 100); };

app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" }); next(); });

// ---- email (set SMTP_URL to send for real; otherwise links are logged and kept in app.locals.outbox) ----
async function mail(to, subject, text) {
  app.locals.outbox.push({ to, subject, text });
  if (process.env.SMTP_URL) { try { await require('nodemailer').createTransport(process.env.SMTP_URL).sendMail({ from: process.env.MAIL_FROM || 'no-reply@casaverde.local', to, subject, text }); } catch (e) { console.error('mail failed', e.message); } }
  else console.log(`[mail to ${to}] ${subject}\n${text}`);
}

// ---- rate limit ----
const hits = new Map();
const rl = (key, max, win) => { const n = Date.now(), a = (hits.get(key) || []).filter(t => n - t < win); if (a.length >= max) throw E(429, 'Too many attempts. Try again later.'); a.push(n); hits.set(key, a); };

// ---- tokens, sessions ----
const issue = (uid, kind, ttl) => { const t = crypto.randomBytes(32).toString('hex'); run('INSERT INTO tokens VALUES(?,?,?,?,0)', sha(t), uid, kind, Date.now() + ttl); return t; };
const consume = (t, kind) => { const r = q('SELECT * FROM tokens WHERE hash=? AND kind=? AND used=0 AND expires>?', sha(String(t)), kind, Date.now()); if (!r) throw E(400, 'Invalid or expired link'); run('UPDATE tokens SET used=1 WHERE hash=?', r.hash); return r.user_id; };
function mkSession(req, res, u, { remember, mfa }) {
  const t = crypto.randomBytes(32).toString('hex'), ttl = mfa ? 2 * 36e5 : remember ? 7 * 864e5 : 864e5;
  run('INSERT INTO sessions VALUES(?,?,?,?,?,?,?)', sha(t), u.id, Date.now(), Date.now() + ttl, req.ip, String(req.headers['user-agent'] || '').slice(0, 200), mfa ? 1 : 0);
  res.append('Set-Cookie', `sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ttl / 1000 | 0}${PROD ? '; Secure' : ''}`);
  run('UPDATE users SET last_login=? WHERE id=?', Date.now(), u.id);
}
app.use((req, res, next) => { // server-side session validation on every request
  const c = (req.headers.cookie || '').split(/;\s*/).map(x => x.split('=')).find(x => x[0] === 'sid');
  if (c) { const s = q('SELECT * FROM sessions WHERE hash=? AND expires>?', sha(c[1]), Date.now()); if (s) { req.sess = s; req.user = q('SELECT * FROM users WHERE id=?', s.user_id); } }
  next();
});
function active(u) { // blocks suspended/banned accounts and clears expired temporary bans
  if (u.status === 'active') return;
  if (u.ban_until && u.ban_until < Date.now()) { run("UPDATE users SET status='active',ban_until=NULL,ban_reason=NULL WHERE id=?", u.id); u.status = 'active'; return; }
  throw E(403, `Account ${u.status}${u.ban_until ? ' until ' + new Date(u.ban_until).toISOString() : ''}${u.ban_reason ? ': ' + u.ban_reason : ''}`);
}
const needUser = req => { if (!req.user || req.user.role === 'admin' && !req.sess.mfa) throw E(401, 'Please log in'); active(req.user); if (!req.user.email_verified) throw E(403, 'Verify your email first'); return req.user; };
const adm = [(req, res, next) => { try { if (!req.user || req.user.role !== 'admin' || !req.sess.mfa) throw E(403, 'Admin access required'); active(req.user); next(); } catch (e) { next(e); } }];

// ---- password + TOTP (admin MFA) ----
const A2 = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
const strong = p => typeof p === 'string' && p.length >= 10 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p);
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32 = buf => { let bits = '', o = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) o += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return o; };
const unb32 = s => { let bits = ''; for (const c of s) bits += B32.indexOf(c).toString(2).padStart(5, '0'); const a = []; for (let i = 0; i + 8 <= bits.length; i += 8) a.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(a); };
const totp = (secret, t = Date.now()) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(t / 30000))); const d = crypto.createHmac('sha1', unb32(secret)).update(c).digest(), o = d[19] & 15;
  return String((((d[o] & 127) << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) % 1e6).padStart(6, '0'); };
const totpOk = (secret, code) => [-1, 0, 1].some(w => totp(secret, Date.now() + w * 30000) === String(code));

// ---- registration, email verification, login ----
const grantBoxes = db.transaction(uid => { for (let s = 1; s <= 3; s++) run('INSERT OR IGNORE INTO boxes(user_id,slot,created) VALUES(?,?,?)', uid, s, Date.now()); });
const createUser = db.transaction((un, em, hash, extra = {}) => {
  const r = run('INSERT INTO users(username,email,pass_hash,provider,google_id,email_verified,created) VALUES(?,?,?,?,?,?,?)', un, em, hash, extra.provider || 'password', extra.gid || null, extra.verified ? 1 : 0, Date.now());
  run('INSERT INTO wallets(user_id,wid) VALUES(?,?)', r.lastInsertRowid, 'W-' + crypto.randomBytes(6).toString('hex').toUpperCase()); // balance starts at $0.00
  if (extra.verified) grantBoxes(r.lastInsertRowid);
  return Number(r.lastInsertRowid);
});
app.post('/api/auth/register', h(async (req, res) => {
  rl('reg' + req.ip, 10, 36e5);
  const { username, email, password, confirm, terms, privacy } = req.body;
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username || '')) throw E(400, 'Username must be 3-20 letters, numbers or _');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email || '') || email.length > 120) throw E(400, 'Invalid email');
  if (!strong(password)) throw E(400, 'Password needs 10+ characters with upper case, lower case and a number');
  if (password !== confirm) throw E(400, 'Passwords do not match');
  if (!terms || !privacy) throw E(400, 'You must accept the terms and the privacy policy');
  if (q('SELECT 1 FROM users WHERE email=?', email)) throw E(409, 'Email already registered');
  if (q('SELECT 1 FROM users WHERE username=?', username)) throw E(409, 'Username not available');
  const id = createUser(username, email, await argon2.hash(password, A2));
  await mail(email, 'Verify your email', `${BASE}/?verify=${issue(id, 'verify', 864e5)}`);
  res.json({ ok: true, message: 'Account created. Check your email to verify it.' });
}));
app.post('/api/auth/verify', h(async (req, res) => {
  const id = consume(req.body.token, 'verify');
  run('UPDATE users SET email_verified=1 WHERE id=?', id); grantBoxes(id); // exactly 3 boxes, enforced by UNIQUE(user_id,promo,slot)
  res.json({ ok: true });
}));
app.post('/api/auth/login', h(async (req, res) => {
  const { identifier = '', password = '', remember } = req.body; rl('login' + req.ip + identifier, 10, 9e5);
  const u = q('SELECT * FROM users WHERE (email=? OR username=?) AND role!=\'admin\'', identifier, identifier);
  if (!u || !u.pass_hash || !await argon2.verify(u.pass_hash, password)) throw E(401, 'Incorrect credentials');
  if (!u.email_verified) throw E(403, 'Email not verified');
  active(u);
  mkSession(req, res, u, { remember }); res.json({ ok: true });
}));
app.post('/api/auth/logout', (req, res) => { if (req.sess) run('DELETE FROM sessions WHERE hash=?', req.sess.hash); res.append('Set-Cookie', 'sid=; Max-Age=0; Path=/'); res.json({ ok: true }); });
app.post('/api/auth/forgot', h(async (req, res) => {
  rl('forgot' + req.ip, 5, 36e5);
  const u = q('SELECT * FROM users WHERE email=? AND pass_hash IS NOT NULL AND role!=\'admin\'', req.body.email || '');
  if (u) await mail(u.email, 'Reset your password', `${BASE}/?reset=${issue(u.id, 'reset', 36e5)}`);
  res.json({ ok: true, message: 'If that email is registered, a reset link has been sent.' }); // never reveals whether the email exists
}));
app.post('/api/auth/reset', h(async (req, res) => {
  const { token, password, confirm } = req.body;
  if (!strong(password)) throw E(400, 'Password needs 10+ characters with upper case, lower case and a number');
  if (password !== confirm) throw E(400, 'Passwords do not match');
  const id = consume(token, 'reset');
  run('UPDATE users SET pass_hash=? WHERE id=?', await argon2.hash(password, A2), id);
  run('DELETE FROM sessions WHERE user_id=?', id); // password change ends every session
  res.json({ ok: true });
}));

// ---- Google OAuth 2.0 (needs GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET; untested without real credentials) ----
const G = () => { if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) throw E(503, 'Google login is not configured'); return { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET, cb: BASE + '/api/auth/google/callback' }; };
app.get('/api/auth/google', h((req, res) => { const g = G(), st = crypto.randomBytes(16).toString('hex');
  res.append('Set-Cookie', `gst=${st}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`);
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: g.id, redirect_uri: g.cb, response_type: 'code', scope: 'openid email profile', state: st })); }));
app.get('/api/auth/google/callback', h(async (req, res) => {
  const g = G(), c = (req.headers.cookie || '').match(/gst=([a-f0-9]+)/); if (!c || c[1] !== req.query.state) throw E(400, 'Invalid state');
  const tok = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ code: req.query.code, client_id: g.id, client_secret: g.secret, redirect_uri: g.cb, grant_type: 'authorization_code' }) })).json();
  const p = await (await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(tok.id_token || ''))).json(); // Google validates the signature
  if (p.aud !== g.id || p.email_verified !== 'true') throw E(400, 'Google account could not be verified');
  let u = q('SELECT * FROM users WHERE google_id=?', p.sub);
  if (!u) { const ex = q('SELECT * FROM users WHERE email=? AND role!=\'admin\'', p.email);
    if (ex) { if (!ex.email_verified) run('UPDATE users SET pass_hash=NULL WHERE id=?', ex.id); // drop a never-verified password so a squatter cannot keep access
      run("UPDATE users SET google_id=?,email_verified=1,provider='google' WHERE id=?", p.sub, ex.id); grantBoxes(ex.id); u = q('SELECT * FROM users WHERE id=?', ex.id); }
    else { let un = (p.email.split('@')[0].replace(/\W/g, '').slice(0, 14) || 'player'); while (q('SELECT 1 FROM users WHERE username=?', un)) un += crypto.randomInt(10); u = q('SELECT * FROM users WHERE id=?', createUser(un, p.email, null, { provider: 'google', gid: p.sub, verified: true })); } }
  active(u); mkSession(req, res, u, { remember: true }); res.redirect('/');
}));

// ---- account ----
app.get('/api/me', h((req, res) => { const u = needUser(req), w = q('SELECT * FROM wallets WHERE user_id=?', u.id);
  res.json({ id: u.id, username: u.username, email: u.email, provider: u.provider, wallet: { id: w.wid, cash: w.cash, promo: w.promo }, rg: { break_until: u.break_until, wager_limit: u.wager_limit } }); }));
app.get('/api/transactions', h((req, res) => { const u = needUser(req), pg = Math.max(0, +req.query.page || 0), cat = req.query.category;
  res.json(all(`SELECT id,category,bucket,amount,bal_after,status,ref,reason,created FROM ledger WHERE user_id=? ${cat ? 'AND category=?' : ''} ORDER BY id DESC LIMIT 20 OFFSET ?`, ...[u.id, ...(cat ? [cat] : []), pg * 20])); }));
app.get('/api/sessions', h((req, res) => { const u = needUser(req);
  res.json(all('SELECT substr(hash,1,12) id,created,expires,ip,ua FROM sessions WHERE user_id=? AND expires>? ORDER BY created DESC', u.id, Date.now()).map(s => ({ ...s, current: req.sess.hash.startsWith(s.id) }))); }));
app.delete('/api/sessions/:id', h((req, res) => { const u = needUser(req); run("DELETE FROM sessions WHERE user_id=? AND substr(hash,1,12)=?", u.id, req.params.id); res.json({ ok: true }); }));
app.post('/api/rg', h((req, res) => { const u = needUser(req), { break_hours, wager_limit } = req.body;
  if (break_hours) { const hrs = Math.min(+break_hours || 0, 24 * 365); run('UPDATE users SET break_until=? WHERE id=?', Date.now() + hrs * 36e5, u.id); }
  if (wager_limit !== undefined) run('UPDATE users SET wager_limit=? WHERE id=?', wager_limit === null || wager_limit === '' ? null : cents(wager_limit), u.id);
  res.json({ ok: true }); }));

// ---- starter boxes: result is generated and committed on the server before the client animates anything ----
app.get('/api/boxes', h((req, res) => { const u = needUser(req); res.json(all('SELECT id,slot,opened,reward FROM boxes WHERE user_id=? ORDER BY slot', u.id)); }));
const openBox = db.transaction((uid, bid) => {
  const b = q('SELECT * FROM boxes WHERE id=? AND user_id=?', bid, uid); if (!b) throw E(404, 'Box not found');
  const r = crypto.randomInt(0, 10000), reward = r < 100 ? 400 : r < 4600 ? 20 : 1; // 1% $4.00, 45% $0.20, 54% $0.01 (unbiased)
  if (run('UPDATE boxes SET opened=?,reward=? WHERE id=? AND opened IS NULL', Date.now(), reward, bid).changes !== 1) throw E(409, 'Box already opened');
  const bucket = (q("SELECT value FROM settings WHERE key='starter_bucket'") || {}).value === 'cash' ? 'cash' : 'promo';
  const t = tx(uid, bucket, reward, 'starter_box', { ref: 'box:' + bid, idem: 'box:' + bid });
  run('UPDATE boxes SET tx_id=? WHERE id=?', t.id, bid);
  return { reward, bucket, roll: r };
});
app.post('/api/boxes/:id/open', h((req, res) => { const u = needUser(req); res.json(openBox(u.id, +req.params.id)); }));

// ---- provably fair seeds + the dice game (the real server-side game) ----
const newSeed = (uid, client) => { const s = crypto.randomBytes(32).toString('hex'); run('UPDATE seeds SET active=0 WHERE user_id=?', uid); run('INSERT INTO seeds(user_id,server_seed,hash,client_seed,created) VALUES(?,?,?,?,?)', uid, s, sha(s), client || crypto.randomBytes(8).toString('hex'), Date.now()); };
const seed = uid => { let s = q('SELECT * FROM seeds WHERE user_id=? AND active=1', uid); if (!s) { newSeed(uid); s = q('SELECT * FROM seeds WHERE user_id=? AND active=1', uid); } return s; };
app.get('/api/fair', h((req, res) => { const u = needUser(req), s = seed(u.id);
  res.json({ server_seed_hash: s.hash, client_seed: s.client_seed, nonce: s.nonce, previous: all('SELECT server_seed,hash,client_seed,nonce FROM seeds WHERE user_id=? AND active=0 ORDER BY id DESC LIMIT 10', u.id) }); }));
app.post('/api/fair/rotate', h((req, res) => { const u = needUser(req); seed(u.id); const cs = String(req.body.client_seed || '').slice(0, 64) || null; newSeed(u.id, cs); res.json({ ok: true }); }));
const roll = (serverSeed, clientSeed, nonce) => Math.floor(parseInt(crypto.createHmac('sha256', serverSeed).update(`${clientSeed}:${nonce}`).digest('hex').slice(0, 8), 16) / 4294967296 * 10000); // 0..9999
const playDice = db.transaction((u, wager, target, over, bucket) => {
  if (u.break_until && u.break_until > Date.now()) throw E(403, 'You are on a break');
  if (u.wager_limit) { const d = q("SELECT COALESCE(SUM(-amount),0) s FROM ledger WHERE user_id=? AND category='game_wager' AND created>?", u.id, Date.now() - 864e5).s; if (d + wager > u.wager_limit) throw E(403, 'Daily wager limit reached'); }
  const s = seed(u.id), nonce = s.nonce, rtp = q("SELECT rtp_bp FROM games WHERE game='dice'").rtp_bp;
  const outcomes = over ? 9999 - target : target; if (outcomes < 100 || outcomes > 9800) throw E(400, 'Win chance must be between 1% and 98%');
  const r = roll(s.server_seed, s.client_seed, nonce), win = over ? r > target : r < target, payout = win ? Math.floor(wager * rtp / outcomes) : 0;
  run('UPDATE seeds SET nonce=nonce+1 WHERE id=?', s.id);
  tx(u.id, bucket, -wager, 'game_wager', { ref: `dice:${s.id}:${nonce}` });
  if (payout) tx(u.id, bucket, payout, 'game_payout', { ref: `dice:${s.id}:${nonce}`, idem: `payout:${s.id}:${nonce}` });
  run('INSERT INTO rounds(user_id,game,bucket,wager,payout,seed_id,nonce,roll,detail,created) VALUES(?,?,?,?,?,?,?,?,?,?)', u.id, 'dice', bucket, wager, payout, s.id, nonce, r, JSON.stringify({ target, over }), Date.now());
  return { roll: r / 100, win, payout, nonce, server_seed_hash: s.hash, client_seed: s.client_seed };
});
app.post('/api/games/dice', h((req, res) => { const u = needUser(req), { wager, target, over, bucket } = req.body;
  const w = cents(wager); if (w < 1) throw E(400, 'Minimum wager is $0.01'); const t = Math.round(+target * 100);
  if (!Number.isInteger(t)) throw E(400, 'Invalid target'); res.json(playDice(u, w, t, !!over, bucket === 'promo' ? 'promo' : 'cash')); }));

// ---- admin ----
app.post('/api/admin/login', h(async (req, res) => {
  const { email = '', password = '', code = '' } = req.body; rl('adm' + req.ip, 5, 9e5);
  const u = q("SELECT * FROM users WHERE email=? AND role='admin'", email);
  if (!u || !await argon2.verify(u.pass_hash, password) || !totpOk(u.totp_secret, code)) { audit(u && u.id, 'admin_login_failed', u && u.id, { ip: req.ip }); throw E(401, 'Incorrect credentials'); }
  mkSession(req, res, u, { mfa: true }); audit(u.id, 'admin_login', u.id, { ip: req.ip }); res.json({ ok: true });
}));
app.get('/api/admin/stats', ...adm, h((req, res) => { const d = Date.now() - (+req.query.days || 30) * 864e5;
  const sum = c => q('SELECT COALESCE(SUM(amount),0) s FROM ledger WHERE category=? AND created>?', c, d).s;
  const wag = -sum('game_wager'), pay = sum('game_payout');
  res.json({ users: q('SELECT COUNT(*) n FROM users WHERE role=\'user\'').n, verified: q('SELECT COUNT(*) n FROM users WHERE role=\'user\' AND email_verified=1').n, restricted: q("SELECT COUNT(*) n FROM users WHERE status!='active'").n,
    new_users: q('SELECT COUNT(*) n FROM users WHERE created>?', d).n, admin_credits: sum('admin_credit'), admin_deductions: -sum('admin_deduction'), starter_rewards: sum('starter_box'), wagers: wag, payouts: pay,
    game_revenue: wag - pay, wallet_liabilities: q('SELECT COALESCE(SUM(cash+promo),0) s FROM wallets').s, recent: all('SELECT id,user_id,category,amount,created FROM ledger ORDER BY id DESC LIMIT 10') }); }));
app.get('/api/admin/users', ...adm, h((req, res) => { const { q: s = '', status = '' } = req.query, pg = Math.max(0, +req.query.page || 0), like = `%${s}%`;
  res.json(all(`SELECT u.id,username,email,status,email_verified,created,last_login,w.cash,w.promo FROM users u JOIN wallets w ON w.user_id=u.id WHERE role='user' AND (username LIKE ? OR email LIKE ? OR u.id=?) ${status ? 'AND status=?' : ''} ORDER BY u.id DESC LIMIT 20 OFFSET ?`, ...[like, like, +s || -1, ...(status ? [status] : []), pg * 20])); }));
app.get('/api/admin/users/:id', ...adm, h((req, res) => { const id = +req.params.id, u = q('SELECT id,username,email,provider,created,last_login,email_verified,status,ban_until,ban_reason FROM users WHERE id=?', id); if (!u) throw E(404, 'No such user');
  const t = c => q('SELECT COALESCE(SUM(amount),0) s FROM ledger WHERE user_id=? AND category=?', id, c).s;
  res.json({ user: u, wallet: q('SELECT * FROM wallets WHERE user_id=?', id), totals: { admin_credits: t('admin_credit'), admin_deductions: -t('admin_deduction'), starter: t('starter_box'), wagers: -t('game_wager'), payouts: t('game_payout') },
    ledger: all('SELECT * FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 30', id), boxes: all('SELECT * FROM boxes WHERE user_id=?', id), notes: all('SELECT * FROM notes WHERE user_id=? ORDER BY id DESC', id),
    moderation: all("SELECT * FROM audit WHERE target_user=? AND action IN ('ban','unban') ORDER BY id DESC", id), logins: all('SELECT created,ip FROM sessions WHERE user_id=? ORDER BY created DESC LIMIT 10', id) }); }));
app.post('/api/admin/wallet', ...adm, h((req, res) => {
  const { userId, type, bucket, category, reason, amount, confirm, idem } = req.body, c = cents(amount);
  if (!['credit', 'deduct'].includes(type) || !['cash', 'promo'].includes(bucket)) throw E(400, 'Bad type or bucket');
  if (!['manual_credit', 'promotional', 'compensation', 'reward', 'correction'].includes(category)) throw E(400, 'Bad category');
  if (!reason || reason.length < 3 || !c) throw E(400, 'Amount and reason are required');
  const w = q('SELECT w.*,u.username FROM wallets w JOIN users u ON u.id=w.user_id WHERE user_id=? AND role=\'user\'', +userId); if (!w) throw E(404, 'No such user');
  const delta = type === 'credit' ? c : -c, after = w[bucket] + delta;
  if (after < 0) throw E(400, 'This deduction would make the balance negative');
  if (!confirm) return res.json({ preview: { user: w.username, bucket, current: w[bucket], change: delta, after, reason } }); // confirmation summary
  const t = db.transaction(() => { const x = tx(w.user_id, bucket, delta, type === 'credit' ? 'admin_credit' : 'admin_deduction', { adminId: req.user.id, reason, ref: category, idem: idem || undefined });
    if (!x.duplicate) audit(req.user.id, 'wallet_' + type, w.user_id, { bucket, amount: delta, reason, category, tx: x.id }); return x; })();
  res.json({ ok: true, tx: t });
}));
app.post('/api/admin/ban', ...adm, h((req, res) => { const { userId, duration, reason } = req.body, map = { '24h': 864e5, '7d': 7 * 864e5, '30d': 30 * 864e5, '90d': 90 * 864e5, permanent: null };
  if (!(duration in map) || !reason) throw E(400, 'Duration and reason are required'); const u = q("SELECT * FROM users WHERE id=? AND role='user'", +userId); if (!u) throw E(404, 'No such user');
  run('UPDATE users SET status=?,ban_until=?,ban_reason=? WHERE id=?', duration === 'permanent' ? 'banned' : 'suspended', map[duration] ? Date.now() + map[duration] : null, reason, u.id);
  run('DELETE FROM sessions WHERE user_id=?', u.id); audit(req.user.id, 'ban', u.id, { duration, reason }); res.json({ ok: true }); }));
app.post('/api/admin/unban', ...adm, h((req, res) => { const u = q("SELECT * FROM users WHERE id=? AND role='user'", +req.body.userId); if (!u) throw E(404, 'No such user');
  run("UPDATE users SET status='active',ban_until=NULL,ban_reason=NULL WHERE id=?", u.id); audit(req.user.id, 'unban', u.id, { reason: req.body.reason || '' }); res.json({ ok: true }); }));
app.post('/api/admin/note', ...adm, h((req, res) => { if (!req.body.note) throw E(400, 'Empty note'); run('INSERT INTO notes(user_id,admin_id,note,created) VALUES(?,?,?,?)', +req.body.userId, req.user.id, String(req.body.note).slice(0, 1000), Date.now()); audit(req.user.id, 'note', +req.body.userId, {}); res.json({ ok: true }); }));
app.get('/api/admin/audit', ...adm, h((req, res) => res.json(all('SELECT * FROM audit ORDER BY id DESC LIMIT 30 OFFSET ?', Math.max(0, +req.query.page || 0) * 30))));
app.get('/api/admin/starter', ...adm, h((req, res) => res.json({ distributed: q('SELECT COUNT(*) n FROM boxes').n, opened: q('SELECT COUNT(*) n FROM boxes WHERE opened IS NOT NULL').n, users: q('SELECT COUNT(DISTINCT user_id) n FROM boxes').n,
  total_rewards: q('SELECT COALESCE(SUM(reward),0) s FROM boxes').s, by_reward: all('SELECT reward,COUNT(*) n FROM boxes WHERE opened IS NOT NULL GROUP BY reward'), bucket: q("SELECT value FROM settings WHERE key='starter_bucket'").value,
  expected_per_box_cents: 13.54, history: all('SELECT b.*,u.username FROM boxes b JOIN users u ON u.id=b.user_id ORDER BY b.id DESC LIMIT 30') })));
app.post('/api/admin/starter-bucket', ...adm, h((req, res) => { if (!['promo', 'cash'].includes(req.body.bucket)) throw E(400, 'Bad bucket'); run("UPDATE settings SET value=? WHERE key='starter_bucket'", req.body.bucket); audit(req.user.id, 'starter_bucket', null, req.body); res.json({ ok: true }); }));
app.get('/api/admin/games', ...adm, h((req, res) => res.json(all("SELECT g.game,g.rtp_bp,COUNT(r.id) rounds,COALESCE(SUM(r.wager),0) wagered,COALESCE(SUM(r.payout),0) paid FROM games g LEFT JOIN rounds r ON r.game=g.game GROUP BY g.game"))));
app.post('/api/admin/rtp', ...adm, h((req, res) => { const bp = +req.body.rtp_bp; if (!Number.isInteger(bp) || bp < 5000 || bp > 9990 || !req.body.reason) throw E(400, 'RTP must be 50.00% to 99.90% with a reason');
  run('UPDATE games SET rtp_bp=? WHERE game=?', bp, req.body.game); audit(req.user.id, 'rtp_change', null, req.body); res.json({ ok: true }); })); // applies to future rounds only


// ================= ALL GAMES, SERVER-SIDE =================
// Every outcome comes from HMAC-SHA256(serverSeed, `${clientSeed}:${nonce}:${block}`): 8 floats in [0,1) per block, read in order.
const stream = (ss, cs, nonce) => { let blk = 0, buf = [], i = 0; return () => { if (i >= buf.length) { const d = crypto.createHmac('sha256', ss).update(`${cs}:${nonce}:${blk++}`).digest(); buf = []; for (let k = 0; k < 32; k += 4) buf.push(d.readUInt32BE(k) / 4294967296); i = 0; } return buf[i++]; }; };
const rtpOf = g => q('SELECT rtp_bp FROM games WHERE game=?', g).rtp_bp / 10000;
const C = (n, r) => { let x = 1; for (let i = 0; i < r; i++) x = x * (n - i) / (i + 1); return x; };
const bucketOf = b => b && b.bucket === 'promo' ? 'promo' : 'cash';
function gate(u, wager) {
  if (u.break_until && u.break_until > Date.now()) throw E(403, 'You are on a break');
  if (u.wager_limit) { const d = q("SELECT COALESCE(SUM(-amount),0) s FROM ledger WHERE user_id=? AND category='game_wager' AND created>?", u.id, Date.now() - 864e5).s; if (d + wager > u.wager_limit) throw E(403, 'Daily wager limit reached'); }
}
const SW = [.4, .3, .18, .09, .03], SB = [8, 15, 40, 100, 500], sbase = (a, b, c) => a === b && b === c ? SB[a] : ((a === 0) + (b === 0) + (c === 0) === 2 ? 2 : 0);
let SM = 0; for (let a = 0; a < 5; a++) for (let b = 0; b < 5; b++) for (let c = 0; c < 5; c++) SM += SW[a] * SW[b] * SW[c] * sbase(a, b, c);
const wp = rf => { const r = rf(); let s = 0; for (let i = 0; i < 5; i++) { s += SW[i]; if (r < s) return i; } return 0; };
const WR = [0, 1.5, 0, 1.7, 0, 2, 0, 1.5, 0, 1.7, 0, 3, 0, 1.5, 0, 2, 0, 1.7, 0, 5], WAVG = WR.reduce((a, b) => a + b, 0) / 20;
const PR = { low: [6, 2.5, 1.4, 1.1, .9, .6, .4, .6, .9, 1.1, 1.4, 2.5, 6], med: [20, 5, 2, 1.2, .6, .4, .3, .4, .6, 1.2, 2, 5, 20], high: [100, 15, 4, 1.5, .4, .2, .1, .2, .4, 1.5, 4, 15, 100] };
const ITM = { pack: ['🃏', 'Pokémon Booster Pack', 5], steam: ['🎟️', 'Steam Gift Card', 20], cup: ['🥤', 'Stanley Quencher', 45], aj1: ['👟', 'Air Jordan 1 Retro High', 180], app: ['🎧', 'AirPods Pro 3', 249], w11: ['⌚', 'Apple Watch Series 11', 399], sw2: ['🎮', 'Nintendo Switch 2', 499], i17: ['📱', 'iPhone 17', 799], i17p: ['📱', 'iPhone 17 Pro', 1099], i17m: ['📱', 'iPhone 17 Pro Max', 1199], gold: ['🥇', 'Gold Bar 1 oz', 4440], sub: ['⌚', 'Rolex Submariner', 10050], subd: ['⌚', 'Rolex Submariner Date', 11350], subg: ['⌚', 'Rolex Submariner Gold', 50900] };
const CS = [{ n: 'Rookie', it: [['pack', .5], ['steam', .3], ['cup', .12], ['aj1', .06], ['app', .019], ['i17', .001]] }, { n: 'Tech', it: [['steam', .35], ['app', .3], ['w11', .2], ['sw2', .1], ['i17p', .04], ['i17m', .01]] },
  { n: 'Apple', it: [['app', .45], ['w11', .3], ['i17', .15], ['i17p', .06], ['i17m', .03], ['sub', .01]] }, { n: 'Time', it: [['aj1', .55], ['sw2', .25], ['i17p', .14], ['gold', .04], ['sub', .015], ['subd', .005]] },
  { n: 'Gold Rush', it: [['cup', .55], ['aj1', .3], ['app', .1], ['gold', .035], ['subd', .01], ['subg', .005]] }];
CS.forEach(c => { c.it = c.it.map(([k, p]) => ({ e: ITM[k][0], n: ITM[k][1], v: ITM[k][2] * 100, p })).sort((a, b) => a.v - b.v); c.ev = c.it.reduce((a, x) => a + x.p * x.v, 0); });
const lim = (rf, rtp, p, w) => { const t = Math.round(+p.target * 100) / 100; if (!(t >= 1.01 && t <= 1000)) throw E(400, 'Target must be 1.01 to 1000');
  const r = Math.max(1, Math.floor(Math.min(1e6, rtp / (1 - rf())) * 100) / 100); return { payout: r >= t ? Math.floor(w * t) : 0, detail: { result: r, target: t } }; };
const GAMES = {
  limbo: lim, crash: lim, // crash here auto-cashes out at your target; the crash point is drawn the same provably-fair way
  flip: (rf, rtp, p, w) => { if (!['heads', 'tails'].includes(p.pick)) throw E(400, 'Pick heads or tails'); const o = rf() < .5 ? 'heads' : 'tails'; return { payout: o === p.pick ? Math.floor(w * 2 * rtp) : 0, detail: { outcome: o } }; },
  wheel: (rf, rtp, p, w) => { const i = Math.floor(rf() * 20), m = WR[i] * rtp / WAVG; return { payout: Math.floor(w * m), detail: { segment: i, mult: m } }; },
  slots: (rf, rtp, p, w) => { const r = [wp(rf), wp(rf), wp(rf)], m = sbase(...r) * rtp / SM; return { payout: Math.floor(w * m), detail: { reels: r, mult: m } }; },
  plinko: (rf, rtp, p, w) => { const R = PR[p.risk]; if (!R) throw E(400, 'Risk must be low, med or high'); let g = 0; const path = []; for (let i = 0; i < 12; i++) { const b = rf() < .5 ? 0 : 1; g += b; path.push(b); }
    const m = R[g] * rtp / R.reduce((a, v, k) => a + v * C(12, k) / 4096, 0); return { payout: Math.floor(w * m), detail: { path, bucket: g, mult: m } }; },
  keno: (rf, rtp, p, w) => { const raw = Array.isArray(p.picks) ? p.picks.map(Number) : String(p.picks || '').split(',').map(Number), pk = [...new Set(raw)];
    if (pk.length < 1 || pk.length > 10 || pk.length !== raw.length || pk.some(x => !Number.isInteger(x) || x < 1 || x > 40)) throw E(400, 'Pick 1 to 10 different numbers from 1 to 40');
    const a = Array.from({ length: 40 }, (_, i) => i + 1); for (let i = 0; i < 10; i++) { const j = i + Math.floor(rf() * (40 - i)); [a[i], a[j]] = [a[j], a[i]]; }
    const d = a.slice(0, 10), h = pk.filter(x => d.includes(x)).length, n = pk.length, h0 = Math.max(1, Math.ceil(n / 2)), L = n - h0 + 1, m = h >= h0 ? rtp / (L * C(n, h) * C(40 - n, 10 - h) / C(40, 10)) : 0;
    return { payout: Math.floor(w * m), detail: { picks: pk, drawn: d, hits: h, mult: m } }; },
  baccarat: (rf, rtp, p, w) => { if (!['player', 'banker', 'tie'].includes(p.side)) throw E(400, 'Bet on player, banker or tie');
    const card = () => 1 + Math.floor(rf() * 13), v = c => c > 9 ? 0 : c, tt = h => h.reduce((a, c) => a + v(c), 0) % 10, P = [card(), card()], B = [card(), card()], p0 = tt(P), b0 = tt(B);
    if (p0 < 8 && b0 < 8) { if (p0 <= 5) { const x = v(P[2] = card()); if (b0 <= 2 || (b0 === 3 && x !== 8) || (b0 === 4 && x > 1 && x < 8) || (b0 === 5 && x > 3 && x < 8) || (b0 === 6 && x > 5 && x < 8)) B.push(card()); } else if (b0 <= 5) B.push(card()); }
    const pt = tt(P), bt = tt(B), o = pt > bt ? 'player' : bt > pt ? 'banker' : 'tie', PW = .4462, BW = .4586, TW = .0952, ret = p.side === 'tie' ? rtp / TW : (rtp - TW) / (p.side === 'player' ? PW : BW);
    return { payout: o === p.side ? Math.floor(w * ret) : (o === 'tie' ? w : 0), detail: { player: P, banker: B, pt, bt, outcome: o } }; },
  cases: (rf, rtp, p) => { const r = rf(); let s = 0, it = p.c.it[0]; for (const x of p.c.it) { s += x.p; if (r < s) { it = x; break; } } return { payout: it.v, detail: { item: it.n, emoji: it.e, value: it.v } }; },
};
const instant = (game, fn) => db.transaction((u, wager, bucket, p) => {
  gate(u, wager); const s = seed(u.id), nonce = s.nonce, rtp = rtpOf(game), o = fn(stream(s.server_seed, s.client_seed, nonce), rtp, p, wager), ref = `${game}:${s.id}:${nonce}`;
  run('UPDATE seeds SET nonce=nonce+1 WHERE id=?', s.id); tx(u.id, bucket, -wager, 'game_wager', { ref });
  if (o.payout) tx(u.id, bucket, o.payout, 'game_payout', { ref, idem: 'payout:' + ref });
  run('INSERT INTO rounds(user_id,game,bucket,wager,payout,seed_id,nonce,roll,detail,created) VALUES(?,?,?,?,?,?,?,?,?,?)', u.id, game, bucket, wager, o.payout, s.id, nonce, null, JSON.stringify(o.detail), Date.now());
  return { ...o, wager, nonce, server_seed_hash: s.hash, client_seed: s.client_seed };
});
const INST = Object.fromEntries(Object.keys(GAMES).map(k => [k, instant(k, GAMES[k])]));
app.get('/api/cases', h((req, res) => { needUser(req); const rtp = rtpOf('cases'); res.json(CS.map((c, i) => ({ i, name: c.n, price: Math.round(c.ev / rtp), items: c.it }))); }));
app.post('/api/games/:name', h((req, res) => { const u = needUser(req), n = req.params.name, b = req.body;
  if (n === 'cases') { const c = CS[+b.case]; if (!c) throw E(404, 'No such case'); return res.json(INST.cases(u, Math.round(c.ev / rtpOf('cases')), bucketOf(b), { c })); }
  if (!INST[n]) throw E(404, 'No such game'); const w = cents(b.wager); if (w < 1) throw E(400, 'Minimum wager is $0.01'); res.json(INST[n](u, w, bucketOf(b), b)); }));

// ---- live (multi-step) games ----
const liveGet = (uid, game) => q("SELECT * FROM live WHERE user_id=? AND game=? AND status='open'", uid, game);
function endLive(L, st, payout, detail, bet) {
  if (payout) tx(L.user_id, L.bucket, payout, 'game_payout', { ref: `${L.game}:live${L.id}`, idem: `payout:live${L.id}` });
  run('UPDATE live SET status=?,state=? WHERE id=?', payout > 0 ? 'won' : 'lost', JSON.stringify(st), L.id);
  run('INSERT INTO rounds(user_id,game,bucket,wager,payout,seed_id,nonce,roll,detail,created) VALUES(?,?,?,?,?,?,?,?,?,?)', L.user_id, L.game, L.bucket, bet, payout, L.seed_id, L.nonce, null, JSON.stringify(detail), Date.now());
}
const startLive = (u, game, w, bucket, build) => { if (liveGet(u.id, game)) throw E(409, 'Finish your current game first'); gate(u, w);
  const s = seed(u.id), nonce = s.nonce, st = build(stream(s.server_seed, s.client_seed, nonce), rtpOf(game));
  run('UPDATE seeds SET nonce=nonce+1 WHERE id=?', s.id); tx(u.id, bucket, -w, 'game_wager', { ref: `${game}:${s.id}:${nonce}` });
  const id = Number(run('INSERT INTO live(user_id,game,bucket,wager,state,seed_id,nonce,created) VALUES(?,?,?,?,?,?,?,?)', u.id, game, bucket, w, JSON.stringify(st), s.id, nonce, Date.now()).lastInsertRowid);
  return { L: { id, user_id: u.id, game, bucket, wager: w, seed_id: s.id, nonce }, st, hash: s.hash }; };
// Mines (5x5). Mine positions are fixed and stored server-side the moment the game starts.
const mmult = (k, m, rtp) => { let x = rtp; for (let i = 0; i < k; i++) x *= (25 - i) / (25 - m - i); return x; };
const mview = (L, st, done) => ({ id: L.id, mines: st.m, open: st.open, mult: st.open.length ? mmult(st.open.length, st.m, st.rtp) : 1, ...(done ? { minePositions: st.mines } : {}), done: !!done });
const minesStart = db.transaction((u, w, bucket, m) => { if (!Number.isInteger(m) || m < 1 || m > 24) throw E(400, 'Mines must be 1 to 24');
  const { L, st, hash } = startLive(u, 'mines', w, bucket, (rf, rtp) => { const a = [...Array(25).keys()]; for (let i = 0; i < m; i++) { const j = i + Math.floor(rf() * (25 - i)); [a[i], a[j]] = [a[j], a[i]]; } return { mines: a.slice(0, m), open: [], m, rtp }; });
  return { ...mview(L, st), server_seed_hash: hash }; });
const minesAct = db.transaction((u, act, tile) => { const L = liveGet(u.id, 'mines'); if (!L) throw E(404, 'No active game'); const st = JSON.parse(L.state);
  if (act === 'reveal') { if (!Number.isInteger(tile) || tile < 0 || tile > 24 || st.open.includes(tile)) throw E(400, 'Bad tile');
    if (st.mines.includes(tile)) { endLive(L, st, 0, { mines: st.mines, open: st.open, hit: tile }, L.wager); return { ...mview(L, st, true), hit: tile, payout: 0 }; }
    st.open.push(tile); if (st.open.length < 25 - st.m) { run('UPDATE live SET state=? WHERE id=?', JSON.stringify(st), L.id); return mview(L, st); } }
  if (!st.open.length) throw E(400, 'Reveal at least one tile first');
  const payout = Math.floor(L.wager * mmult(st.open.length, st.m, st.rtp)); endLive(L, st, payout, { mines: st.mines, open: st.open }, L.wager); return { ...mview(L, st, true), payout }; });
app.post('/api/games/mines/start', h((req, res) => { const u = needUser(req), w = cents(req.body.wager); if (w < 1) throw E(400, 'Minimum wager is $0.01'); res.json(minesStart(u, w, bucketOf(req.body), +req.body.mines)); }));
app.post('/api/games/mines/reveal', h((req, res) => res.json(minesAct(needUser(req), 'reveal', +req.body.tile))));
app.post('/api/games/mines/cashout', h((req, res) => res.json(minesAct(needUser(req), 'cashout'))));
app.get('/api/games/mines/current', h((req, res) => { const u = needUser(req), L = liveGet(u.id, 'mines'); res.json(L ? mview(L, JSON.parse(L.state)) : null); }));
// Blackjack: 6 decks shuffled from the provably-fair stream, dealer stands on 17, blackjack pays 6:5, double on two cards. (Split, insurance and side bets are not built yet.)
const bcv = c => c === 1 ? 11 : Math.min(c, 10), btot = h => { let t = 0, a = 0; for (const c of h) { t += bcv(c); if (c === 1) a++; } while (t > 21 && a) { t -= 10; a--; } return t; };
const bview = (L, st, done, payout) => ({ id: L.id, player: st.P, dealer: done ? st.D : [st.D[0]], ptotal: btot(st.P), dtotal: done ? btot(st.D) : bcv(st.D[0]), bet: L.wager * (st.dbl ? 2 : 1), done: !!done, ...(done ? { payout } : {}) });
const bjDeal = db.transaction((u, w, bucket) => { const { L, st, hash } = startLive(u, 'blackjack', w, bucket, rf => { const sh = []; for (let d = 0; d < 6; d++) for (let k = 0; k < 4; k++) for (let r = 1; r < 14; r++) sh.push(r);
    for (let i = sh.length - 1; i > 0; i--) { const j = Math.floor(rf() * (i + 1)); [sh[i], sh[j]] = [sh[j], sh[i]]; } return { sh, i: 4, P: [sh[0], sh[2]], D: [sh[1], sh[3]], dbl: false }; });
  const p = btot(st.P), d = btot(st.D), up = bcv(st.D[0]);
  if (p === 21 || (up >= 10 && d === 21)) { const pay = d === 21 ? (p === 21 ? w : 0) : Math.floor(w * 2.2); endLive(L, st, pay, { P: st.P, D: st.D }, w); return { ...bview(L, st, true, pay), server_seed_hash: hash }; }
  run('UPDATE live SET state=? WHERE id=?', JSON.stringify(st), L.id); return { ...bview(L, st, false), server_seed_hash: hash }; });
const bjAct = db.transaction((u, act) => { const L = liveGet(u.id, 'blackjack'); if (!L) throw E(404, 'No active hand'); const st = JSON.parse(L.state);
  if (act === 'double') { if (st.P.length !== 2) throw E(400, 'You can only double on two cards'); tx(u.id, L.bucket, -L.wager, 'game_wager', { ref: `blackjack:live${L.id}:double` }); st.dbl = true; st.P.push(st.sh[st.i++]); }
  else if (act === 'hit') { st.P.push(st.sh[st.i++]); if (btot(st.P) < 21) { run('UPDATE live SET state=? WHERE id=?', JSON.stringify(st), L.id); return bview(L, st, false); } }
  const bet = L.wager * (st.dbl ? 2 : 1), p = btot(st.P); let pay = 0;
  if (p <= 21) { while (btot(st.D) < 17) st.D.push(st.sh[st.i++]); const d = btot(st.D); pay = d > 21 || p > d ? bet * 2 : p === d ? bet : 0; }
  endLive(L, st, pay, { P: st.P, D: st.D }, bet); return bview(L, st, true, pay); });
app.post('/api/games/blackjack/deal', h((req, res) => { const u = needUser(req), w = cents(req.body.wager); if (w < 1) throw E(400, 'Minimum wager is $0.01'); res.json(bjDeal(u, w, bucketOf(req.body))); }));
for (const a of ['hit', 'stand', 'double']) app.post('/api/games/blackjack/' + a, h((req, res) => res.json(bjAct(needUser(req), a))));
app.get('/api/games/blackjack/current', h((req, res) => { const u = needUser(req), L = liveGet(u.id, 'blackjack'); res.json(L ? bview(L, JSON.parse(L.state), false) : null); }));

app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => { if (!err.status) console.error(err); res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' }); });
module.exports = { app, totp, b32, G: GAMES, stream, mmult };
if (require.main === module) app.listen(process.env.PORT || 3000, () => console.log('Casa Verde on ' + BASE));
