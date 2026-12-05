const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
app.set('trust proxy', 1);

const PORT = process.env.PORT || 3000;
const DATA_DIR =
  process.env.DATA_DIR ||
  process.env.RAILWAY_VOLUME_MOUNT_PATH ||
  path.join(__dirname, 'data');
const TMP_DIR = path.join(DATA_DIR, 'tmp');
const APK_PATH = path.join(DATA_DIR, 'app.apk');
const META_PATH = path.join(DATA_DIR, 'meta.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECRET = process.env.SESSION_SECRET || ADMIN_PASSWORD || 'dev-secret';

fs.mkdirSync(TMP_DIR, { recursive: true });

// limpa uploads abandonados (> 24h)
for (const f of fs.readdirSync(TMP_DIR)) {
  const p = path.join(TMP_DIR, f);
  try {
    if (Date.now() - fs.statSync(p).mtimeMs > 864e5) fs.unlinkSync(p);
  } catch {}
}

if (!ADMIN_PASSWORD) {
  console.warn('⚠️  Defina a variável ADMIN_PASSWORD para liberar o painel /admin.');
}

/* ---------- metadados ---------- */
const defaultMeta = {
  version: '',
  changelog: '',
  discord: '',
  size: 0,
  updatedAt: null,
  downloads: 0,
};

function readMeta() {
  try {
    return { ...defaultMeta, ...JSON.parse(fs.readFileSync(META_PATH, 'utf8')) };
  } catch {
    return { ...defaultMeta };
  }
}
function writeMeta(meta) {
  const tmp = META_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2));
  fs.renameSync(tmp, META_PATH);
}
const apkExists = () => fs.existsSync(APK_PATH);

/* ---------- auth ---------- */
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('hex');

function makeToken() {
  const exp = String(Date.now() + 7 * 864e5);
  return exp + '.' + sign(exp);
}
function validToken(t) {
  if (!t || typeof t !== 'string') return false;
  const [exp, sig] = t.split('.');
  if (!exp || !sig) return false;
  const expected = sign(exp);
  if (sig.length !== expected.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  return Number(exp) > Date.now();
}
function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return '';
}
function requireAdmin(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'ADMIN_PASSWORD não configurada no servidor.' });
  if (!validToken(getCookie(req, 'mrp_admin'))) return res.status(401).json({ error: 'Não autorizado.' });
  next();
}

const attempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  attempts.set(ip, list);
  return list.length >= 10;
}

/* ---------- público ---------- */
app.get('/api/info', (req, res) => {
  const m = readMeta();
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    available: apkExists(),
    version: m.version,
    changelog: m.changelog,
    discord: m.discord,
    size: apkExists() ? m.size : 0,
    updatedAt: m.updatedAt,
    downloads: m.downloads,
  });
});

app.get('/download', (req, res) => {
  if (!apkExists()) return res.status(404).send('O APK ainda não está disponível.');
  const range = req.headers.range;
  if (!range || /^bytes=0-/.test(range)) {
    const m = readMeta();
    m.downloads = (m.downloads || 0) + 1;
    writeMeta(m);
  }
  res.download(APK_PATH, 'Metropole-RP.apk');
});

/* ---------- admin ---------- */
app.post('/api/admin/login', express.json({ limit: '10kb' }), (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'ADMIN_PASSWORD não configurada no servidor.' });
  if (tooManyAttempts(req.ip)) return res.status(429).json({ error: 'Muitas tentativas. Espere 15 minutos.' });

  const given = crypto.createHash('sha256').update(String((req.body && req.body.password) || '')).digest();
  const real = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (!crypto.timingSafeEqual(given, real)) {
    attempts.get(req.ip).push(Date.now());
    return res.status(401).json({ error: 'Senha incorreta.' });
  }
  res.cookie('mrp_admin', makeToken(), {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure,
    maxAge: 7 * 864e5,
  });
  res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
  res.clearCookie('mrp_admin');
  res.json({ ok: true });
});

app.get('/api/admin/status', requireAdmin, (req, res) => {
  res.json({ ...readMeta(), available: apkExists(), size: apkExists() ? readMeta().size : 0 });
});

// upload em pedaços: sem limite de tamanho do APK
app.post('/api/admin/upload/start', requireAdmin, (req, res) => {
  const id = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(path.join(TMP_DIR, id + '.part'), '');
  res.json({ id });
});

app.put('/api/admin/upload/chunk', requireAdmin, (req, res) => {
  const id = String(req.query.id || '');
  const offset = parseInt(req.query.offset, 10);
  if (!/^[a-f0-9]{32}$/.test(id) || !Number.isFinite(offset) || offset < 0) {
    return res.status(400).json({ error: 'Parâmetros inválidos.' });
  }
  const file = path.join(TMP_DIR, id + '.part');
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Upload não encontrado.' });

  const ws = fs.createWriteStream(file, { flags: 'r+', start: offset });
  req.pipe(ws);
  ws.on('finish', () => res.json({ ok: true }));
  ws.on('error', () => res.status(500).json({ error: 'Erro ao gravar o arquivo.' }));
  req.on('aborted', () => ws.destroy());
  req.on('error', () => ws.destroy());
});

app.post('/api/admin/upload/finish', requireAdmin, express.json({ limit: '100kb' }), (req, res) => {
  const { id, size, version, changelog } = req.body || {};
  if (!/^[a-f0-9]{32}$/.test(String(id))) return res.status(400).json({ error: 'ID inválido.' });
  const file = path.join(TMP_DIR, id + '.part');
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Upload não encontrado.' });

  const real = fs.statSync(file).size;
  if (real !== Number(size)) {
    return res.status(400).json({ error: `Tamanho não confere (recebido ${real}, esperado ${size}). Tente de novo.` });
  }
  // APK é um arquivo ZIP: começa com "PK"
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(2);
  fs.readSync(fd, head, 0, 2, 0);
  fs.closeSync(fd);
  if (head.toString() !== 'PK') {
    fs.unlinkSync(file);
    return res.status(400).json({ error: 'Esse arquivo não parece ser um APK.' });
  }

  fs.renameSync(file, APK_PATH);
  const m = readMeta();
  m.size = real;
  m.version = String(version || '').slice(0, 40);
  m.changelog = String(changelog || '').slice(0, 2000);
  m.updatedAt = new Date().toISOString();
  writeMeta(m);
  res.json({ ok: true });
});

app.post('/api/admin/meta', requireAdmin, express.json({ limit: '100kb' }), (req, res) => {
  const m = readMeta();
  const b = req.body || {};
  if (typeof b.version === 'string') m.version = b.version.slice(0, 40);
  if (typeof b.changelog === 'string') m.changelog = b.changelog.slice(0, 2000);
  if (typeof b.discord === 'string') {
    const d = b.discord.trim();
    if (d && !/^https?:\/\//i.test(d)) return res.status(400).json({ error: 'O link precisa começar com http:// ou https://' });
    m.discord = d.slice(0, 300);
  }
  writeMeta(m);
  res.json({ ok: true });
});

app.delete('/api/admin/apk', requireAdmin, (req, res) => {
  if (apkExists()) fs.unlinkSync(APK_PATH);
  const m = readMeta();
  m.size = 0;
  m.updatedAt = null;
  writeMeta(m);
  res.json({ ok: true });
});

/* ---------- páginas ---------- */
app.get('/admin', (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex');
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: '1h' }));

app.listen(PORT, () => console.log(`Metrópole RP site rodando na porta ${PORT} | dados em ${DATA_DIR}`));
