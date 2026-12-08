const app = $('#app'); let tab = 'dash', days = 30;
(async () => { try { await api('/api/admin/stats'); main(); } catch (e) { login(); } })();
function login() {
  app.innerHTML = `<header><h1>Admin</h1></header><div class="card"><form id="f"><label>Email<input name="email" type="email" required></label><label>Password<input name="password" type="password" required></label><label>6-digit authenticator code<input name="code" inputmode="numeric" maxlength="6" required></label><button class="go">Sign in</button></form></div>`;
  bind('#f', async d => { await api('/api/admin/login', 'POST', d); main(); });
}
function main() {
  const T = { dash: 'Dashboard', users: 'Users', wallet: 'Wallet Management', starter: 'Starter Boxes', games: 'Games / RTP', audit: 'Audit Log' };
  app.innerHTML = `<header><h1>Casa Verde Admin</h1><a class="go alt" href="/">Player site</a></header><nav>${Object.entries(T).map(([k, v]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${v}</button>`).join('')}</nav><div id="view"></div>`;
  app.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { tab = b.dataset.t; main(); });
  ({ dash, users, wallet: () => walletView(), starter, games, audit })[tab]().catch(e => { if (e.status === 403) login(); else toast(e.message, true); });
}
async function dash() {
  const s = await api('/api/admin/stats?days=' + days), c = (l, v) => `<div class="stat">${l}<b>${v}</b></div>`;
  $('#view').innerHTML = `<div class="card"><label>Period<select id="d">${[[1, 'Today'], [2, 'Yesterday and today'], [7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days']].map(([v, l]) => `<option value="${v}" ${v == days ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
  <div class="grid">${c('Registered users', s.users)}${c('Verified', s.verified)}${c('Suspended or banned', s.restricted)}${c('New in period', s.new_users)}${c('Admin credits', money(s.admin_credits))}${c('Admin deductions', money(s.admin_deductions))}${c('Starter rewards', money(s.starter_rewards))}${c('Wagers', money(s.wagers))}${c('Payouts', money(s.payouts))}${c('Game revenue (wagers - payouts)', money(s.game_revenue))}${c('Wallet liabilities (owed to users, NOT revenue)', money(s.wallet_liabilities))}</div>
  <h3>Recent transactions</h3>${table([['ID', r => r.id], ['User', r => r.user_id], ['Type', r => esc(r.category)], ['Amount', r => money(r.amount)], ['Date', r => when(r.created)]], s.recent)}</div>`;
  $('#d').onchange = e => { days = +e.target.value; dash(); };
}
async function users(q = '', status = '', page = 0) {
  const rows = await api(`/api/admin/users?q=${encodeURIComponent(q)}&status=${status}&page=${page}`);
  $('#view').innerHTML = `<div class="card"><form id="f" class="row"><input name="q" value="${esc(q)}" placeholder="Username, email or ID" style="flex:1"><select name="status"><option value="">All</option>${['active', 'suspended', 'banned'].map(s => `<option ${s === status ? 'selected' : ''}>${s}</option>`).join('')}</select><button class="go">Search</button></form>
  ${table([['ID', r => r.id], ['User', r => `<a href="#" data-u="${r.id}" style="color:#00e701">${esc(r.username)}</a>`], ['Email', r => esc(r.email)], ['Verified', r => r.email_verified ? 'Yes' : 'No'], ['Status', r => r.status], ['Cash', r => money(r.cash)], ['Promo', r => money(r.promo)]], rows)}
  <p class="row"><button class="alt" id="pv" ${page ? '' : 'disabled'}>Previous</button><button class="alt" id="nx" ${rows.length < 20 ? 'disabled' : ''}>Next</button></p></div><div id="prof"></div>`;
  bind('#f', d => users(d.q, d.status)); $('#pv').onclick = () => users(q, status, page - 1); $('#nx').onclick = () => users(q, status, page + 1);
  app.querySelectorAll('[data-u]').forEach(a => a.onclick = e => { e.preventDefault(); profile(+a.dataset.u); });
}
async function profile(id) {
  const p = await api('/api/admin/users/' + id), u = p.user, t = p.totals;
  $('#prof').innerHTML = `<div class="card"><h2>${esc(u.username)} (#${u.id})</h2><div class="grid"><div class="stat">Status<b>${u.status}</b></div><div class="stat">Cash<b>${money(p.wallet.cash)}</b></div><div class="stat">Promo<b>${money(p.wallet.promo)}</b></div><div class="stat">Admin credits<b>${money(t.admin_credits)}</b></div><div class="stat">Starter<b>${money(t.starter)}</b></div><div class="stat">Wagers<b>${money(t.wagers)}</b></div><div class="stat">Payouts<b>${money(t.payouts)}</b></div></div>
  <p>${esc(u.email)} | ${u.provider} | joined ${when(u.created)} | last login ${when(u.last_login)} | ${u.email_verified ? 'verified' : 'unverified'}${u.ban_reason ? ' | ' + esc(u.ban_reason) : ''}</p>
  <h3>Moderation</h3><form id="b" class="row"><select name="duration">${['24h', '7d', '30d', '90d', 'permanent'].map(d => `<option>${d}</option>`).join('')}</select><input name="reason" placeholder="Reason" required style="flex:1"><button class="danger">Suspend / ban</button><button type="button" class="alt" id="ub">Restore</button></form>
  <h3>Notes (private)</h3><form id="n" class="row"><input name="note" placeholder="Add a note" required style="flex:1"><button class="go">Add</button></form>${table([['Date', r => when(r.created)], ['Admin', r => r.admin_id], ['Note', r => esc(r.note)]], p.notes)}
  <h3>Recent ledger</h3>${table([['ID', r => r.id], ['Date', r => when(r.created)], ['Type', r => r.category], ['Bucket', r => r.bucket], ['Amount', r => money(r.amount)], ['After', r => money(r.bal_after)], ['Reason', r => esc(r.reason || '')]], p.ledger)}
  <h3>Starter boxes</h3>${table([['Box', r => r.slot], ['Opened', r => when(r.opened)], ['Reward', r => r.reward == null ? '-' : money(r.reward)], ['Tx', r => r.tx_id || '-']], p.boxes)}
  <h3>Moderation history</h3>${table([['Date', r => when(r.created)], ['Action', r => r.action], ['Detail', r => esc(r.detail)]], p.moderation)}<p><button class="alt" id="w">Manage this wallet</button></p></div>`;
  bind('#b', async d => { await api('/api/admin/ban', 'POST', { ...d, userId: id }); toast('Done'); profile(id); });
  $('#ub').onclick = async () => { await api('/api/admin/unban', 'POST', { userId: id }); toast('Restored'); profile(id); };
  bind('#n', async d => { await api('/api/admin/note', 'POST', { ...d, userId: id }); profile(id); });
  $('#w').onclick = () => { tab = 'wallet'; main(); walletView(id); };
}
function walletView(id = '') {
  $('#view').innerHTML = `<div class="card"><h2>Wallet Management</h2><form id="f"><label>User ID<input name="userId" value="${id}" required></label><label>Action<select name="type"><option value="credit">Add funds</option><option value="deduct">Remove funds</option></select></label><label>Balance<select name="bucket"><option value="cash">Withdrawable cash</option><option value="promo">Restricted promo</option></select></label><label>Category<select name="category"><option value="manual_credit">Manual balance credit</option><option value="promotional">Promotional credit</option><option value="compensation">Compensation</option><option value="reward">Approved reward</option><option value="correction">Accounting correction</option></select></label><label>Amount ($)<input name="amount" required></label><label>Reason<input name="reason" required minlength="3"></label><button class="go">Review</button></form><div id="pre"></div></div>`;
  bind('#f', async d => {
    const idem = crypto.randomUUID(), r = await api('/api/admin/wallet', 'POST', { ...d, userId: +d.userId });
    const p = r.preview; $('#pre').innerHTML = `<div class="card"><h3>Confirm</h3><p>User: ${esc(p.user)}<br>Balance: ${p.bucket}<br>Current: ${money(p.current)}<br>Adjustment: ${money(p.change)}<br>New balance: ${money(p.after)}<br>Reason: ${esc(p.reason)}</p><button class="go" id="ok">Confirm</button></div>`;
    $('#ok').onclick = async e => { e.target.disabled = true; try { await api('/api/admin/wallet', 'POST', { ...d, userId: +d.userId, confirm: true, idem }); toast('Wallet updated'); $('#pre').innerHTML = ''; } catch (x) { toast(x.message, true); e.target.disabled = false; } };
  });
  return Promise.resolve();
}
async function starter() {
  const s = await api('/api/admin/starter');
  $('#view').innerHTML = `<div class="card"><h2>Starter Box Management</h2><div class="grid"><div class="stat">Distributed<b>${s.distributed}</b></div><div class="stat">Opened<b>${s.opened}</b></div><div class="stat">Unopened<b>${s.distributed - s.opened}</b></div><div class="stat">Participating users<b>${s.users}</b></div><div class="stat">Rewards issued<b>${money(s.total_rewards)}</b></div>${s.by_reward.map(r => `<div class="stat">${money(r.reward)} rewards<b>${r.n}</b></div>`).join('')}</div>
  <p class="note">Odds: $4.00 1%, $0.20 45%, $0.01 54%. Expected value $0.1354 per box ($0.4062 for three). Rewards currently go to the <b>${s.bucket}</b> balance. Disclose this rule to players.</p>
  <form id="f" class="row"><select name="bucket"><option value="promo">Credit to promo (restricted)</option><option value="cash">Credit to withdrawable cash</option></select><button class="go">Update rule</button></form>
  ${table([['Box', r => r.id], ['User', r => esc(r.username)], ['Created', r => when(r.created)], ['Opened', r => when(r.opened)], ['Reward', r => r.reward == null ? '-' : money(r.reward)], ['Tx', r => r.tx_id || '-']], s.history)}</div>`;
  bind('#f', async d => { await api('/api/admin/starter-bucket', 'POST', d); toast('Updated for future openings'); starter(); });
}
async function games() {
  const g = await api('/api/admin/games');
  $('#view').innerHTML = `<div class="card"><h2>Games / RTP</h2>${table([['Game', r => r.game], ['Published RTP', r => (r.rtp_bp / 100).toFixed(2) + '%'], ['Rounds', r => r.rounds], ['Wagered', r => money(r.wagered)], ['Paid out', r => money(r.paid)], ['Observed RTP', r => r.wagered ? (r.paid / r.wagered * 100).toFixed(2) + '%' : 'n/a']], g)}
  <h3>Change published RTP</h3><form id="f"><label>Game<select name="game">${['dice','limbo','crash','flip','wheel','keno','plinko','slots','baccarat','mines','cases'].map(g=>`<option>${g}</option>`).join('')}</select></label><label>RTP in basis points (9800 = 98.00%)<input name="rtp_bp" type="number" min="5000" max="9990" required></label><label>Reason (logged)<input name="reason" required></label><button class="go">Apply to future rounds</button></form><p class="note">Past rounds are never changed. Announce RTP changes to players before they take effect.</p></div>`;
  bind('#f', async d => { await api('/api/admin/rtp', 'POST', { ...d, rtp_bp: +d.rtp_bp }); toast('RTP updated'); games(); });
}
async function audit(page = 0) {
  const a = await api('/api/admin/audit?page=' + page);
  $('#view').innerHTML = `<div class="card"><h2>Audit log (append-only)</h2>${table([['ID', r => r.id], ['Date', r => when(r.created)], ['Admin', r => r.admin_id || '-'], ['Action', r => r.action], ['User', r => r.target_user || '-'], ['Detail', r => `<span class="mono">${esc(r.detail)}</span>`]], a)}<p class="row"><button class="alt" id="pv" ${page ? '' : 'disabled'}>Previous</button><button class="alt" id="nx" ${a.length < 30 ? 'disabled' : ''}>Next</button></p></div>`;
  $('#pv').onclick = () => audit(page - 1); $('#nx').onclick = () => audit(page + 1);
}
