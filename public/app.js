const app = $('#app'); let me, tab = 'slots', MUTE = false, AC;
function snd(f, d) { if (MUTE) return; try { AC = AC || new AudioContext(); const o = AC.createOscillator(), g = AC.createGain(); o.frequency.value = f; g.gain.value = .08; o.connect(g); g.connect(AC.destination); o.start(); g.gain.exponentialRampToValueAtTime(.0001, AC.currentTime + d); o.stop(AC.currentTime + d); } catch (e) {} }
const q = new URLSearchParams(location.search);
async function boot() {
  if (q.get('verify')) { try { await api('/api/auth/verify', 'POST', { token: q.get('verify') }); toast('Email verified. You can log in now.'); } catch (e) { toast(e.message, true); } history.replaceState(null, '', '/'); }
  if (q.get('reset')) return resetView(q.get('reset'));
  try { me = await api('/api/me'); main(); } catch (e) { authView(); }
}
function authView(mode = 'login') {
  const f = {
    login: `<h2>Log in</h2><form id="f"><label>Email or username<input name="identifier" required></label><label>Password<input name="password" type="password" required></label><label><span><input style="width:auto" type="checkbox" name="remember"> Remember me</span></label><button class="go">Log in</button></form><p><a class="go alt" href="/api/auth/google">Continue with Google</a></p>`,
    register: `<h2>Create account</h2><form id="f"><label>Username<input name="username" required minlength="3" maxlength="20"></label><label>Email<input name="email" type="email" required></label><label>Password<input name="password" type="password" required minlength="10"></label><label>Confirm password<input name="confirm" type="password" required></label><label><span><input style="width:auto" type="checkbox" name="terms" value="1"> I accept the terms and conditions</span></label><label><span><input style="width:auto" type="checkbox" name="privacy" value="1"> I accept the privacy policy</span></label><button class="go">Create account</button></form><p class="note">Password: 10+ characters with upper case, lower case and a number.</p>`,
    forgot: `<h2>Reset password</h2><form id="f"><label>Email<input name="email" type="email" required></label><button class="go">Send reset link</button></form>`
  }[mode];
  app.innerHTML = `<header><h1>Casa Verde</h1></header><div class="card">${f}<p class="row"><button class="alt" data-m="login">Log in</button><button class="alt" data-m="register">Register</button><button class="alt" data-m="forgot">Forgot password</button></p></div>`;
  app.querySelectorAll('[data-m]').forEach(b => b.onclick = () => authView(b.dataset.m));
  bind('#f', async d => {
    if (mode === 'login') { await api('/api/auth/login', 'POST', { ...d, remember: !!d.remember }); me = await api('/api/me'); main(); }
    else if (mode === 'register') { const r = await api('/api/auth/register', 'POST', { ...d, terms: !!d.terms, privacy: !!d.privacy }); toast(r.message); authView('login'); }
    else { const r = await api('/api/auth/forgot', 'POST', d); toast(r.message); }
  });
}
function resetView(token) {
  app.innerHTML = `<header><h1>Casa Verde</h1></header><div class="card"><h2>Choose a new password</h2><form id="f"><label>New password<input name="password" type="password" required></label><label>Confirm<input name="confirm" type="password" required></label><button class="go">Change password</button></form></div>`;
  bind('#f', async d => { await api('/api/auth/reset', 'POST', { ...d, token }); history.replaceState(null, '', '/'); toast('Password changed. Log in again.'); authView(); });
}
async function main() {
  me = await api('/api/me').catch(() => null); if (!me) return authView();
  const tabs = { slots: 'Slots', blackjack: 'Blackjack', baccarat: 'Baccarat', dice: 'Dice', limbo: 'Limbo', mines: 'Mines', crash: 'Crash', plinko: 'Plinko', keno: 'Keno', flip: 'Flip', wheel: 'Wheel', cases: 'Cases', boxes: 'Caja de Inicio', history: 'History', fair: 'Provably Fair', account: 'Account' };
  app.innerHTML = `<header><h1>Casa Verde</h1><div class="bal"><span class="pill">Cash ${money(me.wallet.cash)}</span><span class="pill">Promo ${money(me.wallet.promo)}</span><button class="alt" id="out">Log out</button></div></header>
  <nav>${Object.entries(tabs).map(([k, v]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${v}</button>`).join('')}</nav><div id="view"></div>`;
  app.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { tab = b.dataset.t; main(); });
  $('#out').onclick = async () => { await api('/api/auth/logout', 'POST'); me = null; authView(); };
  await ({ boxes, dice, history: hist, fair, account, mines, blackjack, cases }[tab] || (() => play(tab)))();
}
async function boxes() {
  const list = await api('/api/boxes'), left = list.filter(b => b.opened == null).length;
  $('#view').innerHTML = `<div class="card"><h2>CAJA DE INICIO</h2><p>Open your three free welcome boxes and discover your rewards.</p><div class="boxes">${list.map(b => {
    const r = b.reward, cls = b.opened ? ' r' + (r >= 400 ? 4 : r >= 20 ? 2 : 1) : '';
    return `<div class="bx${cls}" data-id="${b.id}"><b>Box ${b.slot}</b><div class="gift">${b.opened ? (r >= 400 ? '💎' : '🪙') : '🎁'}</div><div><b class="rw">${b.opened ? money(r) : 'Unopened'}</b></div><button class="go" ${b.opened ? 'disabled' : ''}>${b.opened ? 'Opened' : 'Open'}</button></div>`;
  }).join('')}</div><p class="note"><span id="left">${left}</span> unopened. Odds per box: $4.00 1%, $0.20 45%, $0.01 54%. Expected value $0.1354 per box. The server decides the result before the animation starts. Rewards go to your promotional balance.</p><button class="alt" id="mute">Sound: on</button></div>`;
  $('#mute').onclick = e => { MUTE = !MUTE; e.target.textContent = 'Sound: ' + (MUTE ? 'off' : 'on'); };
  app.querySelectorAll('.bx button:not(:disabled)').forEach(btn => btn.onclick = async () => {
    const card = btn.closest('.bx'); btn.disabled = true;
    try {
      const res = await api(`/api/boxes/${card.dataset.id}/open`, 'POST'); card.classList.add('shake'); snd(220, .3);
      setTimeout(() => { card.className = 'bx r' + (res.reward >= 400 ? 4 : res.reward >= 20 ? 2 : 1);
        card.querySelector('.gift').textContent = res.reward >= 400 ? '💎' : '🪙'; card.querySelector('.rw').textContent = money(res.reward); btn.textContent = 'Opened';
        for (let i = 0; i < (res.reward >= 400 ? 28 : 12); i++) { const p = document.createElement('span'), a = Math.random() * 6.28, d = 40 + Math.random() * 60; p.className = 'pt'; p.style.cssText = `--x:${Math.cos(a) * d}px;--y:${Math.sin(a) * d}px;background:${res.reward >= 400 ? '#ffd23f' : '#3b82f6'}`; card.appendChild(p); }
        res.reward >= 400 ? [523, 659, 784, 1047].forEach((f, k) => setTimeout(() => snd(f, .35), k * 110)) : snd(res.reward >= 20 ? 660 : 330, .3);
        toast(`You won ${money(res.reward)}`); $('#left').textContent = Math.max(0, +$('#left').textContent - 1); api('/api/me').then(m => { me = m; $('.bal').innerHTML = `<span class="pill">Cash ${money(m.wallet.cash)}</span><span class="pill">Promo ${money(m.wallet.promo)}</span><button class="alt" id="out">Log out</button>`; $('#out').onclick = async () => { await api('/api/auth/logout', 'POST'); authView(); }; });
      }, 800);
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  });
}
function dice() {
  $('#view').innerHTML = `<div class="card"><h2>Dice</h2><div class="big" id="roll">--.--</div><form id="f"><label>Wager ($)<input name="wager" value="0.10" required></label><label>Target (2 to 98)<input name="target" type="number" min="2" max="98" step="0.01" value="50"></label><label>Direction<select name="over"><option value="1">Roll over</option><option value="">Roll under</option></select></label><label>Balance<select name="bucket"><option value="cash">Cash</option><option value="promo">Promo</option></select></label><button class="go">Roll</button></form><p class="note">RTP is set by the server (default 98.00%, see Provably Fair). Each roll uses your server seed hash, client seed and a nonce.</p><div id="res" class="note"></div></div>`;
  bind('#f', async d => { const r = await api('/api/games/dice', 'POST', { wager: d.wager, target: d.target, over: !!d.over, bucket: d.bucket });
    $('#roll').textContent = r.roll.toFixed(2); $('#roll').style.color = r.win ? '#00e701' : '#ed4163'; $('#res').textContent = `${r.win ? 'Win ' + money(r.payout) : 'Loss'} | nonce ${r.nonce} | server seed hash ${r.server_seed_hash}`;
    snd(r.win ? 660 : 200, .25); me = await api('/api/me'); $('.bal').firstChild.textContent = 'Cash ' + money(me.wallet.cash); $('.bal').children[1].textContent = 'Promo ' + money(me.wallet.promo); });
}
async function hist(page = 0, cat = '') {
  const rows = await api(`/api/transactions?page=${page}&category=${cat}`);
  $('#view').innerHTML = `<div class="card"><h2>Transactions</h2><label>Type<select id="cat">${['', 'starter_box', 'admin_credit', 'admin_deduction', 'game_wager', 'game_payout'].map(c => `<option value="${c}" ${c === cat ? 'selected' : ''}>${c || 'All'}</option>`).join('')}</select></label>${table([['ID', r => r.id], ['Date', r => when(r.created)], ['Type', r => esc(r.category)], ['Balance', r => r.bucket], ['Amount', r => money(r.amount)], ['Status', r => r.status], ['Note', r => esc(r.reason || r.ref || '')]], rows)}<p class="row"><button class="alt" id="pv" ${page ? '' : 'disabled'}>Previous</button><button class="alt" id="nx" ${rows.length < 20 ? 'disabled' : ''}>Next</button></p></div>`;
  $('#cat').onchange = e => hist(0, e.target.value); $('#pv').onclick = () => hist(page - 1, cat); $('#nx').onclick = () => hist(page + 1, cat);
}
async function fair() {
  const f = await api('/api/fair');
  $('#view').innerHTML = `<div class="card"><h2>Provably Fair</h2><p class="mono">Active server seed hash (SHA-256):<br>${f.server_seed_hash}</p><p>Client seed: <b>${esc(f.client_seed)}</b> | Next nonce: <b>${f.nonce}</b></p><form id="f" class="row"><input name="client_seed" placeholder="New client seed (optional)" style="flex:1"><button class="go">Rotate seeds</button></form><p class="note">Rotating reveals your current server seed so you can check every roll made with it. Changing the client seed also rotates the server seed.</p>
  <h3>Previous seeds</h3>${table([['Server seed', r => `<span class="mono">${r.server_seed}</span>`], ['Client seed', r => esc(r.client_seed)], ['Rolls', r => r.nonce]], f.previous)}
  <h3>Verify a roll</h3><form id="v"><label>Server seed<input name="s" required></label><label>Client seed<input name="c" required></label><label>Nonce<input name="n" value="0" required></label><button class="go">Verify</button></form><p class="mono" id="vo"></p></div>`;
  bind('#f', async d => { await api('/api/fair/rotate', 'POST', d); toast('Seeds rotated'); fair(); });
  bind('#v', async d => { const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(d.s), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); const sig = hx(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${d.c}:${d.n}`)));
    const h = hx(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(d.s))); $('#vo').innerHTML = `Server seed hash: ${h}<br>HMAC-SHA256: ${sig}<br>Dice roll: ${(Math.floor(parseInt(sig.slice(0, 8), 16) / 4294967296 * 10000) / 100).toFixed(2)}`; });
}
async function account() {
  const s = await api('/api/sessions');
  $('#view').innerHTML = `<div class="card"><h2>Account</h2><p>${esc(me.username)} | ${esc(me.email)} | Wallet ${esc(me.wallet.id)}</p><h3>Active sessions</h3>${table([['Started', r => when(r.created)], ['IP', r => esc(r.ip)], ['Device', r => esc((r.ua || '').slice(0, 50))], ['', r => r.current ? 'This device' : `<button class="alt" data-s="${r.id}">End</button>`]], s)}</div>
  <div class="card"><h2>Responsible gaming</h2><form id="f"><label>Take a break for (hours)<input name="break_hours" type="number" min="1" max="8760" placeholder="e.g. 24"></label><label>Daily wager limit ($, empty to remove)<input name="wager_limit" value="${me.rg.wager_limit ? (me.rg.wager_limit / 100).toFixed(2) : ''}"></label><button class="go">Save</button></form><p class="note">${me.rg.break_until > Date.now() ? 'Break active until ' + when(me.rg.break_until) : 'No break active.'} A break cannot be shortened once set.</p></div>`;
  app.querySelectorAll('[data-s]').forEach(b => b.onclick = async () => { await api('/api/sessions/' + b.dataset.s, 'DELETE'); account(); });
  bind('#f', async d => { await api('/api/rg', 'POST', { break_hours: d.break_hours || undefined, wager_limit: d.wager_limit }); toast('Saved'); me = await api('/api/me'); account(); });
}

const SYM = ['🍒', '🍋', '🔔', '⭐', '7'], RK = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const IG = {
  slots: { f: [], note: 'Three of a kind pays; two cherries pay too.', show: r => `${r.detail.reels.map(i => SYM[i]).join('  ')}   ${r.detail.mult.toFixed(2)}×` },
  limbo: { f: [['target', 'Target multiplier', '2']], note: 'Win if the result reaches your target.', show: r => `Result ${r.detail.result.toFixed(2)}× (target ${r.detail.target}×)` },
  crash: { f: [['target', 'Auto cash out at', '2']], note: 'The server draws the crash point; you win if it passes your cash-out multiplier.', show: r => `Crashed at ${r.detail.result.toFixed(2)}× (your cash-out ${r.detail.target}×)` },
  flip: { f: [['pick', 'Pick', 'heads', ['heads', 'tails']]], note: 'Pays 1.96× at 98% RTP.', show: r => `${r.detail.outcome === 'heads' ? '👑' : '⭐'} ${r.detail.outcome}` },
  wheel: { f: [], note: '20 equal segments.', show: r => `Segment ${r.detail.segment + 1}: ${r.detail.mult.toFixed(2)}×` },
  plinko: { f: [['risk', 'Risk', 'med', ['low', 'med', 'high']]], note: '12 rows.', show: r => `${r.detail.path.map(b => b ? '↘' : '↙').join('')}  bucket ${r.detail.bucket} (${r.detail.mult.toFixed(2)}×)` },
  keno: { f: [['picks', 'Pick 1-10 numbers from 1-40, comma separated', '3,7,11,18,25']], note: '10 of 40 numbers are drawn.', show: r => `Drawn: ${r.detail.drawn.join(', ')} | Hits ${r.detail.hits} (${r.detail.mult.toFixed(2)}×)` },
  baccarat: { f: [['side', 'Bet on', 'player', ['player', 'banker', 'tie']]], note: 'Ties push player and banker bets.', show: r => `Player ${r.detail.player.map(c => RK[c]).join(' ')} = ${r.detail.pt}  |  Banker ${r.detail.banker.map(c => RK[c]).join(' ')} = ${r.detail.bt}  →  ${r.detail.outcome}` },
};
async function refresh() { me = await api('/api/me'); const b = $('.bal'); b.children[0].textContent = 'Cash ' + money(me.wallet.cash); b.children[1].textContent = 'Promo ' + money(me.wallet.promo); }
const wagerFields = `<label>Wager ($)<input name="wager" value="1.00" required></label><label>Balance<select name="bucket"><option value="cash">Cash</option><option value="promo">Promo</option></select></label>`;
function play(g) {
  const c = IG[g], fld = c.f.map(([n, l, v, o]) => `<label>${l}${o ? `<select name="${n}">${o.map(x => `<option ${x === v ? 'selected' : ''}>${x}</option>`).join('')}</select>` : `<input name="${n}" value="${v}">`}</label>`).join('');
  $('#view').innerHTML = `<div class="card"><h2>${tab[0].toUpperCase() + tab.slice(1)}</h2><div class="big" id="gout">&nbsp;</div><div id="msg" class="note" style="text-align:center"></div><form id="f">${wagerFields}${fld}<button class="go">Play</button></form><p class="note">${c.note} Runs on the server, RTP set in the admin panel (default 98%). Every round uses your seed hash, client seed and nonce.</p></div>`;
  bind('#f', async d => { const r = await api('/api/games/' + g, 'POST', d), o = $('#gout');
    if (g === 'crash' || g === 'limbo') { const end = r.detail.result; let x = 1; const iv = setInterval(() => { x = Math.min(end, x * 1.08 + .02); o.textContent = x.toFixed(2) + '×'; if (x >= end) { clearInterval(iv); fin(); } }, 30); } else { o.textContent = c.show(r); fin(); }
    function fin() { o.textContent = c.show(r); o.style.color = r.payout > 0 ? '#00e701' : '#ed4163'; o.style.fontSize = '1.2rem';
      $('#msg').textContent = `${r.payout ? 'Won ' + money(r.payout) : 'No win'} (wager ${money(r.wager)}) | nonce ${r.nonce} | seed hash ${r.server_seed_hash.slice(0, 16)}…`; snd(r.payout ? 660 : 200, .25); refresh(); } });
}
async function mines() {
  let g = await api('/api/games/mines/current'), end = null;
  const draw = () => { const v = end || g; $('#view').innerHTML = `<div class="card"><h2>Mines</h2>${!g ? `<form id="f">${wagerFields}<label>Mines (1-24)<input name="mines" type="number" min="1" max="24" value="3"></label><button class="go">Start</button></form>` :
    `<p>Multiplier <b>${v.mult.toFixed(2)}×</b> | ${v.mines} mines${end ? (end.payout ? ` | Won ${money(end.payout)}` : ' | Boom') : ''}</p><div class="grid" style="grid-template-columns:repeat(5,1fr);max-width:340px;margin:auto">${Array.from({ length: 25 }, (_, i) => { const o = v.open.includes(i), m = v.minePositions && v.minePositions.includes(i);
      return `<button class="alt" data-i="${i}" ${end || o ? 'disabled' : ''} style="aspect-ratio:1;font-size:1.4rem;padding:0;${m ? 'background:#4a1a28' : o ? 'background:#0b3d22' : ''}">${m ? '💣' : o ? '💎' : ''}</button>`; }).join('')}</div>
    <p class="row"><button class="go" id="co" ${end || !g.open.length ? 'disabled' : ''}>Cash out</button>${end ? '<button class="alt" id="again">New game</button>' : ''}</p>`}<p class="note">Mine positions are fixed on the server when you start; you only see them when the game ends. RTP 98%.</p></div>`;
    bind('#f', async d => { g = await api('/api/games/mines/start', 'POST', { wager: d.wager, bucket: d.bucket, mines: +d.mines }); end = null; refresh(); draw(); });
    app.querySelectorAll('[data-i]').forEach(b => b.onclick = async () => { try { const r = await api('/api/games/mines/reveal', 'POST', { tile: +b.dataset.i }); if (r.done) { end = r; snd(200, .3); refresh(); } else { g = r; snd(660, .1); } draw(); } catch (e) { toast(e.message, true); } });
    const co = $('#co'); co && (co.onclick = async () => { end = await api('/api/games/mines/cashout', 'POST'); snd(784, .3); refresh(); draw(); }); const ag = $('#again'); ag && (ag.onclick = () => { g = null; end = null; draw(); }); };
  draw();
}
async function blackjack() {
  let h = await api('/api/games/blackjack/current'); const card = c => `<span class="pill" style="display:inline-block;margin:2px;background:#fff;color:#1a2c38">${RK[c]}</span>`;
  const draw = () => { $('#view').innerHTML = `<div class="card"><h2>Blackjack</h2>${h ? `<p>Dealer ${h.dealer.map(card).join('')}${h.done ? '' : '<span class="pill" style="display:inline-block;margin:2px">?</span>'} (${h.dtotal})</p><p>You ${h.player.map(card).join('')} (${h.ptotal})</p><p class="big" style="font-size:1.3rem">${h.done ? (h.payout > h.bet ? 'You win ' + money(h.payout - h.bet) : h.payout === h.bet ? 'Push' : 'You lose ' + money(h.bet)) : ''}</p>` : ''}
    <div class="row">${!h || h.done ? '' : '<button class="go" data-a="hit">Hit</button><button class="go alt" data-a="stand">Stand</button>' + (h.player.length === 2 ? '<button class="go alt" data-a="double">Double</button>' : '')}</div>${!h || h.done ? `<form id="f">${wagerFields}<button class="go">Deal</button></form>` : ''}
    <p class="note">6 decks shuffled by the provably-fair stream, dealer stands on 17, blackjack pays 6:5, double on two cards. Split, insurance and side bets are not built yet.</p></div>`;
    bind('#f', async d => { h = await api('/api/games/blackjack/deal', 'POST', d); refresh(); draw(); });
    app.querySelectorAll('[data-a]').forEach(b => b.onclick = async () => { try { h = await api('/api/games/blackjack/' + b.dataset.a, 'POST'); if (h.done) refresh(); draw(); } catch (e) { toast(e.message, true); } }); }; draw();
}
async function cases() {
  const list = await api('/api/cases');
  $('#view').innerHTML = `<div id="res" class="big" style="font-size:1.4rem"></div>${list.map(c => `<div class="card"><h2>${esc(c.name)} case: ${money(c.price)}</h2>${table([['Item', r => `${r.e} ${esc(r.n)}`], ['Value', r => money(r.v)], ['Odds', r => (r.p * 100).toFixed(1) + '%']], c.items.slice().reverse())}<p class="row"><button class="go" data-c="${c.i}">Open for ${money(c.price)}</button></p></div>`).join('')}<p class="note">Case price = (sum of item value × odds) ÷ 0.98, so every case returns 98%. Item values are approximate retail or market prices.</p>`;
  app.querySelectorAll('[data-c]').forEach(b => b.onclick = async () => { try { const r = await api('/api/games/cases', 'POST', { case: +b.dataset.c, bucket: 'cash' }); $('#res').textContent = `${r.detail.emoji} ${r.detail.item} worth ${money(r.payout)}`; $('#res').style.color = r.payout >= r.wager ? '#00e701' : '#ed4163'; snd(r.payout >= r.wager ? 660 : 300, .3); refresh(); window.scrollTo(0, 0); } catch (e) { toast(e.message, true); } });
}
boot();
