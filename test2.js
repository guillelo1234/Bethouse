process.env.DB_FILE = '/tmp/casa-t2-' + Date.now() + '.db';
const assert = require('assert'), crypto = require('crypto');
const { app, G, stream } = require('./server'), { db, tx, reconcile } = require('./db');
let ok = 0; const t = (n, c) => { assert(c, 'FAILED: ' + n); ok++; console.log('ok -', n); };
// 1) Monte Carlo RTP of every instant game against the published 98%, using the real provably-fair stream
const ITM = [], CS = []; // cases are checked analytically in test.js math; here the stat games
const trials = { limbo: [200000, { target: 2 }], crash: [200000, { target: 3 }], flip: [200000, { pick: 'heads' }], wheel: [200000, {}], slots: [400000, {}],
  plinko: [200000, { risk: 'med' }], keno: [200000, { picks: [1, 2, 3, 4, 5] }], baccarat: [200000, { side: 'banker' }] };
const W = 100000; // $1000 wager so flooring to cents is negligible
for (const [g, [n, p]] of Object.entries(trials)) {
  let paid = 0; for (let i = 0; i < n; i++) paid += G[g](stream(crypto.randomBytes(16).toString('hex'), 'c', i), .98, p, W).payout;
  const rtp = paid / (n * W); t(`${g} RTP ${(rtp * 100).toFixed(2)}% (target 98%)`, Math.abs(rtp - .98) < (g === 'slots' || g === 'plinko' ? .035 : .02));
}
const srv = app.listen(0), base = 'http://localhost:' + srv.address().port;
const client = () => { let ck = ''; return async (p, m = 'GET', b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', cookie: ck }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { s: r.status, j: await r.json().catch(() => ({})) }; }; };
(async () => {
  const argon2 = require('argon2'); const U = client();
  db.prepare("INSERT INTO users(username,email,pass_hash,email_verified,created) VALUES('zed','zed@x.com',?,1,?)").run(await argon2.hash('Sup3rSecretPw'), Date.now());
  db.prepare("INSERT INTO wallets(user_id,wid) VALUES(1,'W-T')").run(); tx(1, 'cash', 5000000, 'admin_credit', { reason: 'test' });
  let r = await U('/api/auth/login', 'POST', { identifier: 'zed', password: 'Sup3rSecretPw' }); t('login', r.s === 200);
  const bal = async () => (await U('/api/me')).j.wallet.cash;
  for (const [g, p] of [['limbo', { target: 2 }], ['crash', { target: 1.5 }], ['flip', { pick: 'tails' }], ['wheel', {}], ['slots', {}], ['plinko', { risk: 'high' }], ['keno', { picks: '3,7,11' }], ['baccarat', { side: 'player' }]]) {
    const b0 = await bal(); r = await U('/api/games/' + g, 'POST', { wager: '1.00', ...p }); const b1 = await bal();
    t(`${g} plays and settles through the wallet`, r.s === 200 && b1 === b0 - 100 + r.j.payout);
  }
  const cases = (await U('/api/cases')).j; t('5 cases with derived prices', cases.length === 5 && cases[0].price > 0);
  const b0 = await bal(); r = await U('/api/games/cases', 'POST', { case: 0 }); t('case opens, pays item value', r.s === 200 && (await bal()) === b0 - cases[0].price + r.j.payout);
  r = await U('/api/games/keno', 'POST', { wager: '1.00', picks: '1,1' }); t('invalid keno picks rejected', r.s === 400);
  r = await U('/api/games/limbo', 'POST', { wager: '99999999', target: 2 }); t('cannot wager more than balance', r.s === 400);
  // mines
  r = await U('/api/games/mines/start', 'POST', { wager: '1.00', mines: 3 }); t('mines starts, positions hidden', r.s === 200 && !r.j.minePositions);
  r = await U('/api/games/mines/start', 'POST', { wager: '1.00', mines: 3 }); t('only one live mines game at a time', r.s === 409);
  const st = JSON.parse(db.prepare("SELECT state FROM live WHERE game='mines'").get().state), safe = [...Array(25).keys()].filter(i => !st.mines.includes(i));
  r = await U('/api/games/mines/cashout', 'POST'); t('cannot cash out before revealing', r.s === 400);
  r = await U('/api/games/mines/reveal', 'POST', { tile: safe[0] }); t('safe tile raises multiplier', r.j.mult > 1 && !r.j.done);
  r = await U('/api/games/mines/reveal', 'POST', { tile: safe[0] }); t('same tile cannot be revealed twice', r.s === 400);
  const b2 = await bal(); r = await U('/api/games/mines/cashout', 'POST'); t('cash out pays wager x multiplier', r.j.payout === Math.floor(100 * (.98 * 25 / 22)) && (await bal()) === b2 + r.j.payout);
  await U('/api/games/mines/start', 'POST', { wager: '1.00', mines: 5 }); const st2 = JSON.parse(db.prepare("SELECT state FROM live WHERE status='open' AND game='mines'").get().state);
  r = await U('/api/games/mines/reveal', 'POST', { tile: st2.mines[0] }); t('hitting a mine ends the game and reveals the board', r.j.done && r.j.payout === 0 && r.j.minePositions.length === 5);
  // blackjack
  let hands = 0, finished = 0; for (let i = 0; i < 25; i++) { r = await U('/api/games/blackjack/deal', 'POST', { wager: '1.00' }); hands++;
    while (r.j && !r.j.done) r = await U('/api/games/blackjack/' + (r.j.ptotal < 17 ? 'hit' : 'stand'), 'POST'); if (r.j.done) finished++; }
  t('25 blackjack hands play to completion', finished === 25);
  r = await U('/api/games/blackjack/deal', 'POST', { wager: '1.00' }); if (!r.j.done) { const d = await U('/api/games/blackjack/double', 'POST'); t('double takes one card and ends the hand', d.j.done && d.j.player.length === 3); }
  r = await U('/api/games/blackjack/deal', 'POST', { wager: '1.00' }); if (!r.j.done) { const x = await U('/api/games/blackjack/deal', 'POST', { wager: '1.00' }); t('cannot start a second hand while one is open', x.s === 409); await U('/api/games/blackjack/stand', 'POST'); }
  t('ledger reconciles with wallets after all games', reconcile().length === 0);
  console.log(`\nALL ${ok} CHECKS PASSED`); srv.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
