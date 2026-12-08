// Usage: node scripts/create-admin.js you@example.com 'StrongPassw0rd!'
// Prints the TOTP secret to add to an authenticator app. Admin login ALWAYS requires the 6-digit code.
const crypto = require('crypto'), argon2 = require('argon2'), { db } = require('../db'), { b32 } = require('../server');
(async () => {
  const [email, pw] = process.argv.slice(2);
  if (!email || !pw || pw.length < 12) { console.error('Usage: node scripts/create-admin.js email password(12+ chars)'); process.exit(1); }
  const secret = b32(crypto.randomBytes(20));
  db.prepare("INSERT INTO users(username,email,pass_hash,email_verified,role,totp_secret,created) VALUES(?,?,?,1,'admin',?,?)")
    .run('admin_' + crypto.randomBytes(3).toString('hex'), email, await argon2.hash(pw, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }), secret, Date.now());
  console.log('Admin created.\nTOTP secret:', secret, '\notpauth://totp/CasaVerde:' + email + '?secret=' + secret + '&issuer=CasaVerde');
})();
