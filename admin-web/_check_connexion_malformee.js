/**
 * Une connexion mal formée est un refus ordinaire, jamais une panne.
 *
 * Un identifiant connu et un mot de passe absent faisaient lever bcrypt hors
 * de tout `try` : le panneau s'arrêtait, sans qu'il faille être connecté
 * (25 décembre 2026). Le vrai `server.js` est lancé avec un dossier de données
 * temporaire ; il doit refuser, compter la tentative et rester debout.
 *
 *   node _check_connexion_malformee.js
 */
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');
const fs   = require('fs');
const http = require('http');
const os   = require('os');
const path = require('path');

const PORT     = 4950 + (process.pid % 300);
const PORT_API = PORT + 1000;
const DIR      = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-malforme-'));

let echecs = 0;
const verifier = (juste, m) => { console.log((juste ? '  ✓ ' : '  ✗ ') + m); if (!juste) echecs++; };

fs.writeFileSync(path.join(DIR, 'sub_admins.json'), JSON.stringify([{
  id: 's1', name: 'Alice', username: 'alice', passwordHash: bcrypt.hashSync('MotDePasseDeBanc123', 4),
  permissions: ['pronostics:read'], isActive: true, createdAt: new Date().toISOString(), lastLoginAt: null,
}]));
fs.writeFileSync(path.join(DIR, 'settings.json'), JSON.stringify({ loginMaxAttempts: 50 }));

const api = http.createServer((req, res) => {
  req.resume();
  res.setHeader('Content-Type', 'application/json');
  res.statusCode = 401;
  res.end('{"message":"non"}');
});

const envoyer = (corps) => new Promise((resolve) => {
  const r = http.request({ host: '127.0.0.1', port: PORT, path: '/admin/login', method: corps == null ? 'GET' : 'POST',
    headers: corps == null ? {} : { 'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(corps), Origin: `http://127.0.0.1:${PORT}` } }, (res) => {
    let body = '';
    res.on('data', (c) => body += c);
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  r.on('error', () => resolve({ status: 0, body: '' }));
  r.end(corps ?? undefined);
});

(async () => {
  await new Promise((r) => api.listen(PORT_API, '127.0.0.1', r));
  const serveur = spawn(process.execPath, ['server.js'], { cwd: __dirname, stdio: 'ignore',
    env: { ...process.env, ADMIN_PORT: String(PORT), PORT: String(PORT), ADMIN_DATA_DIR: DIR,
      API_URL: `http://127.0.0.1:${PORT_API}/api/v1`, NODE_ENV: 'test',
      ADMIN_SESSION_SECRET: 'banc-connexion-malformee-0123456789abcdef',
      ADMIN_DELEGATION_SECRET: 'banc-connexion-malformee-0123456789abcdef' } });
  let arrete = false;
  serveur.on('exit', () => { arrete = true; });
  try {
    for (let i = 0; i < 80 && !arrete && (await envoyer(null)).status !== 200; i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
    verifier((await envoyer(null)).status === 200, 'le panneau répond');
    const inconnu = await envoyer('username=personne&password=faux');
    for (const [nom, corps] of [
      ['identifiant connu, sans mot de passe', 'username=alice'],
      ['identifiant connu, mot de passe en liste', 'username=alice&password[]=a&password[]=b'],
      ['identifiant en objet', 'username[a]=1&password=x'],
      ['formulaire vide', ''],
    ]) {
      const r = await envoyer(corps);
      verifier(r.status === inconnu.status, `${nom} : même réponse qu'un identifiant inconnu (${r.status})`);
    }
    verifier(!arrete && (await envoyer(null)).status === 200, 'le panneau est toujours debout');
  } finally {
    serveur.kill();
    api.close();
    fs.rmSync(DIR, { recursive: true, force: true });
  }
  console.log(echecs ? `\n${echecs} échec(s)` : '\nTout est en ordre.');
  process.exit(echecs ? 1 : 0);
})();
