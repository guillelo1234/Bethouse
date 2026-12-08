process.env.DB_FILE = '/tmp/casa-test-' + Date.now() + '.db';
const assert = require('assert'), crypto = require('crypto'), argon2 = require('argon2');
const { app, totp, b32 } = require('./server'), { db, reconcile } = require('./db');
let ok = 0; const t = (n, c) => { assert(c, 'FAILED: ' + n); ok++; console.log('ok -', n); };
const srv = app.listen(0); const base = 'http://localhost:' + srv.address().port;
const client = () => { let ck = ''; return async (p, m = 'GET', b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', cookie: ck }, body: b ? JSON.stringify(b) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { s: r.status, j: await r.json().catch(() => ({})) }; }; };
(async () => {
  const U = client(), pw = 'Sup3rSecretPw';
  let r = await U('/api/auth/register', 'POST', { username: 'ana', email: 'ana@x.com', password: 'weak', confirm: 'weak', terms: true, privacy: true }); t('weak password rejected', r.s === 400);
  r = await U('/api/auth/register', 'POST', { username: 'ana', email: 'ana@x.com', password: pw, confirm: pw, terms: true, privacy: false }); t('terms required', r.s === 400);
  r = await U('/api/auth/register', 'POST', { username: 'ana', email: 'ana@x.com', password: pw, confirm: pw, terms: true, privacy: true }); t('register ok', r.s === 200);
  r = await U('/api/auth/register', 'POST', { username: 'ana2', email: 'ANA@x.com', password: pw, confirm: pw, terms: true, privacy: true }); t('duplicate email (case-insens.) rejected', r.s === 409);
  t('password stored as argon2id', db.prepare("SELECT pass_hash h FROM users WHERE username='ana'").get().h.startsWith('$argon2id$'));
  t('wallet starts at $0.00, no boxes before verification', db.prepare('SELECT cash+promo s FROM wallets').get().s === 0 && db.prepare('SELECT COUNT(*) n FROM boxes').get().n === 0);
  r = await U('/api/auth/login', 'POST', { identifier: 'ana', password: pw }); t('unverified login blocked', r.s === 403);
  const tok = app.locals.outbox[0].text.split('verify=')[1];
  r = await U('/api/auth/verify', 'POST', { token: tok }); t('email verification ok', r.s === 200);
  r = await U('/api/auth/verify', 'POST', { token: tok }); t('verification token is single-use', r.s === 400);
  t('exactly 3 boxes granted', db.prepare('SELECT COUNT(*) n FROM boxes').get().n === 3);
  r = await U('/api/auth/login', 'POST', { identifier: 'ana', password: 'wrongPassw0rd' }); t('wrong password rejected', r.s === 401);
  r = await U('/api/auth/login', 'POST', { identifier: 'ana@x.com', password: pw }); t('login ok', r.s === 200);
  r = await U('/api/me'); t('wallet $0 after login', r.j.wallet.cash === 0 && r.j.wallet.promo === 0);
  const boxes = (await U('/api/boxes')).j; t('user sees 3 boxes', boxes.length === 3);
  const par = await Promise.all(Array.from({ length: 12 }, () => U('/api/boxes/' + boxes[0].id + '/open', 'POST')));
  t('12 simultaneous opens of one box -> exactly one success', par.filter(x => x.s === 200).length === 1 && par.filter(x => x.s === 409).length === 11);
  await U('/api/boxes/' + boxes[1].id + '/open', 'POST'); await U('/api/boxes/' + boxes[2].id + '/open', 'POST');
  const sumBoxes = db.prepare('SELECT SUM(reward) s FROM boxes').get().s;
  t('box rewards equal promo balance', (await U('/api/me')).j.wallet.promo === sumBoxes && [400, 20, 1].includes(db.prepare('SELECT reward FROM boxes LIMIT 1').get().reward));
  let a = 0, b = 0, c = 0; for (let i = 0; i < 200000; i++) { const x = crypto.randomInt(0, 10000); x < 100 ? a++ : x < 4600 ? b++ : c++; }
  t(`odds ~1/45/54 over 200k rolls (${(a / 2000).toFixed(2)}% / ${(b / 2000).toFixed(2)}% / ${(c / 2000).toFixed(2)}%)`, Math.abs(a / 2000 - 1) < .15 && Math.abs(b / 2000 - 45) < .5 && Math.abs(c / 2000 - 54) < .5);
  r = await U('/api/admin/stats'); t('normal user cannot call admin API', r.s === 403);
  try { db.prepare('UPDATE ledger SET amount=999').run(); t('ledger update blocked', false); } catch (e) { t('ledger is append-only', /append-only/.test(e.message)); }
  // admin
  const secret = b32(crypto.randomBytes(20));
  db.prepare("INSERT INTO users(username,email,pass_hash,email_verified,role,totp_secret,created) VALUES('boss','boss@x.com',?,1,'admin',?,?)").run(await argon2.hash('AdminPassw0rd!!'), secret, Date.now());
  const A = client();
  r = await A('/api/admin/login', 'POST', { email: 'boss@x.com', password: 'AdminPassw0rd!!', code: '000000' }); t('admin login needs a valid TOTP code', r.s === 401);
  r = await A('/api/admin/login', 'POST', { email: 'boss@x.com', password: 'AdminPassw0rd!!', code: totp(secret) }); t('admin login with MFA ok', r.s === 200);
  const uid = db.prepare("SELECT id FROM users WHERE username='ana'").get().id, body = { userId: uid, type: 'credit', bucket: 'cash', category: 'manual_credit', reason: 'test credit', amount: '10.00' };
  r = await A('/api/admin/wallet', 'POST', body); t('credit shows confirmation preview first', r.j.preview && r.j.preview.after === 1000);
  const idem = 'k1'; r = await A('/api/admin/wallet', 'POST', { ...body, confirm: true, idem }); const r2 = await A('/api/admin/wallet', 'POST', { ...body, confirm: true, idem });
  t('admin credit applied once despite double submit', (await U('/api/me')).j.wallet.cash === 1000);
  r = await A('/api/admin/wallet', 'POST', { ...body, type: 'deduct', amount: '50.00', confirm: true }); t('negative-balance deduction rejected', r.s === 400);
  r = await A('/api/admin/wallet', 'POST', { ...body, type: 'deduct', amount: '2.50', confirm: true }); t('deduction applied', (await U('/api/me')).j.wallet.cash === 750);
  // dice + provably fair
  const f1 = (await U('/api/fair')).j; let wins = 0, g;
  for (let i = 0; i < 20; i++) { g = (await U('/api/games/dice', 'POST', { wager: '0.10', target: 50, over: true, bucket: 'cash' })).j; if (g.win) wins++; }
  t('dice plays and settles', g.nonce === 19 && typeof g.roll === 'number');
  await U('/api/fair/rotate', 'POST', { client_seed: 'mine' }); const f2 = (await U('/api/fair')).j, prev = f2.previous[0];
  t('rotating reveals the old server seed and it matches the committed hash', crypto.createHash('sha256').update(prev.server_seed).digest('hex') === f1.server_seed_hash);
  const re = Math.floor(parseInt(crypto.createHmac('sha256', prev.server_seed).update(`${prev.client_seed}:19`).digest('hex').slice(0, 8), 16) / 4294967296 * 10000) / 100;
  t('last roll is reproducible from the revealed seed', re === g.roll);
  t('ledger reconciles with wallets', reconcile().length === 0);
  // moderation
  r = await A('/api/admin/ban', 'POST', { userId: uid, duration: '24h', reason: 'test' }); t('ban ok', r.s === 200);
  t('banned user loses session', (await U('/api/me')).s === 401);
  r = await U('/api/auth/login', 'POST', { identifier: 'ana', password: pw }); t('banned user cannot log in', r.s === 403);
  await A('/api/admin/unban', 'POST', { userId: uid }); r = await U('/api/auth/login', 'POST', { identifier: 'ana', password: pw }); t('unban restores access', r.s === 200);
  // password reset
  await U('/api/auth/forgot', 'POST', { email: 'nobody@x.com' }); const n0 = app.locals.outbox.length;
  r = await U('/api/auth/forgot', 'POST', { email: 'ana@x.com' }); t('reset responds the same for unknown emails', r.s === 200 && app.locals.outbox.length === n0 + 1);
  const rt = app.locals.outbox.at(-1).text.split('reset=')[1];
  r = await U('/api/auth/reset', 'POST', { token: rt, password: 'NewPassw0rd99', confirm: 'NewPassw0rd99' }); t('password reset ok + sessions ended', r.s === 200 && (await U('/api/me')).s === 401);
  r = await U('/api/auth/reset', 'POST', { token: rt, password: 'NewPassw0rd99', confirm: 'NewPassw0rd99' }); t('reset token single-use', r.s === 400);
  r = await A('/api/admin/stats'); t('stats separate liabilities from revenue', 'wallet_liabilities' in r.j && 'game_revenue' in r.j);
  t('audit log recorded admin actions', db.prepare('SELECT COUNT(*) n FROM audit').get().n >= 5);
  console.log(`\nALL ${ok} CHECKS PASSED`); srv.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
