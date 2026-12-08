# Casa Verde backend (play-money / admin-credit build, no crypto yet)

Node 20+, Express, SQLite (better-sqlite3), Argon2id.

## Run
    npm install
    node scripts/create-admin.js you@example.com 'A-long-password-12+'   # prints the TOTP secret for your authenticator app
    NODE_ENV=production BASE_URL=https://your-domain.com npm start
    npm test                                                              # 38 end-to-end checks (accounts, wallet, boxes, admin)
    node test2.js                                                         # 32 checks: every game + 200k-round RTP simulations

Player site: `/`   Admin portal: `/admin.html` (password + authenticator code required)

Copy `.env.example` and set SMTP_URL (verification and reset emails) and the Google keys. Without SMTP_URL, links are printed in the server log.
Run behind HTTPS (cookies are Secure in production). Use a process manager and back up the SQLite file.

## What exists
- Register (Argon2id), email verification, login, logout, password reset, Google OAuth route, server-side sessions (HttpOnly, SameSite=Strict, rotated per login), session list and revoke
- Wallet + append-only ledger in integer cents; the ONLY ways to add withdrawable cash are admin credits (and crypto later). Registration gives $0.00
- Caja de Inicio: 3 boxes per verified account, server-side CSPRNG, odds 1% / 45% / 54%, atomic and single-open
- Admin: MFA login, dashboard, user search + profile + notes, wallet credit/deduct with confirmation + idempotency, bans (24h/7d/30d/90d/permanent), starter box stats and rule, RTP config, audit log
- Games, all server-side and settled through the same wallet/ledger: slots, blackjack, baccarat, dice, limbo, mines, crash (auto cash-out), plinko, keno, flip, wheel, cases. Outcomes come from HMAC-SHA256(serverSeed, clientSeed:nonce:block); mines and blackjack hold their state on the server
- Provably fair: committed server-seed hash, client seed, nonce, seed rotation with reveal, verifier. Dice is the server-side game
- Responsible gaming: breaks and daily wager limit

## Not built yet
Crypto deposits/withdrawals and price feeds (waiting for your addresses and provider), case battles, blackjack split/insurance/side bets, live (real-time) crash, email-change flow, IP allowlist and login alerts for admins, promotion versioning UI, charts.
