// GULP online relay and persistent top-50 leaderboard.
const http = require('http');
const { WebSocketServer } = require('ws');

const MAX = 24;
const FRONTEND_ORIGIN = 'https://gulp-xi.vercel.app';
const SCORE_KEY = 'gulp:leaderboard:scores';
const DATA_KEY = 'gulp:leaderboard:players';
const rate = new Map();

const SAVE_SCORE = [
  "local old=redis.call('ZSCORE',KEYS[1],ARGV[1])",
  "if (not old) or tonumber(ARGV[2])>tonumber(old) then",
  " redis.call('ZADD',KEYS[1],ARGV[2],ARGV[1])",
  " redis.call('HSET',KEYS[2],ARGV[1],ARGV[3])",
  'end',
  "local tail=redis.call('ZREVRANGE',KEYS[1],50,-1)",
  "for _,id in ipairs(tail) do redis.call('ZREM',KEYS[1],id); redis.call('HDEL',KEYS[2],id) end",
  'return 1',
].join('\n');

const READ_TOP = [
  "local ids=redis.call('ZREVRANGE',KEYS[1],0,49)",
  'local rows={}',
  "for _,id in ipairs(ids) do local row=redis.call('HGET',KEYS[2],id); if row then table.insert(rows,row) end end",
  'return rows',
].join('\n');

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function cors(req, res) {
  res.setHeader('Vary', 'Origin');
  if (req.headers.origin === FRONTEND_ORIGIN) {
    res.setHeader('Access-Control-Allow-Origin', FRONTEND_ORIGIN);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
}

function redisConfigured() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

function demoEntries() {
  const names = ['Alex', 'Sam', 'Jordan', 'Taylor', 'Riley', 'Casey', 'Jamie', 'Morgan', 'Avery', 'Cameron', 'Robin', 'Charlie', 'Drew', 'Jessie', 'Quinn', 'Skyler', 'Arjun', 'Aarav', 'Ishaan', 'Kabir', 'Aisha', 'Maya', 'Anaya', 'Diya', 'Rohan', 'Rahul', 'Neha', 'Priya', 'Zoya', 'Omar', 'Noah', 'Liam', 'Emma', 'Olivia', 'Mia', 'Ethan', 'Lucas', 'Leo', 'Sofia', 'Isabella', 'Amir', 'Nina', 'Kai', 'Max', 'Ben', 'Grace', 'Ella', 'Theo', 'Finn', 'Aiden'];
  return names.map((name, i) => ({
    name,
    score: 700 - i * 6,
    level: 1 + (i % 8),
    bots: 6,
    difficulty: ['easy', 'medium', 'hard'][i % 3],
    demo: true,
  }));
}

async function redis(command) {
  const endpoint = process.env.UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
  });
  const payload = await response.json();
  if (!response.ok || payload.error) throw new Error('Leaderboard datastore request failed');
  return payload.result;
}

function rateAllowed(id) {
  const now = Date.now();
  let entry = rate.get(id);
  if (!entry || now - entry.started > 60_000) {
    if (!entry && rate.size >= 5000) {
      for (const [key, value] of rate) if (now - value.started > 60_000) rate.delete(key);
      if (rate.size >= 5000) return false;
    }
    entry = { started: now, count: 0 };
    rate.set(id, entry);
  }
  entry.count += 1;
  return entry.count <= 8;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2048) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

const srv = http.createServer(async (req, res) => {
  cors(req, res);
  const pathname = new URL(req.url, 'http://localhost').pathname;

  if (pathname === '/' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('gulp server ok');
    return;
  }
  if (pathname !== '/api/leaderboard') {
    json(res, 404, { error: 'not-found' });
    return;
  }
  if (req.method === 'OPTIONS') {
    if (req.headers.origin !== FRONTEND_ORIGIN) { json(res, 403, { error: 'origin-not-allowed' }); return; }
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.headers.origin && req.headers.origin !== FRONTEND_ORIGIN) {
    json(res, 403, { error: 'origin-not-allowed' });
    return;
  }
  if (!redisConfigured() && req.method === 'GET') {
    json(res, 200, { entries: demoEntries(), demo: true });
    return;
  }
  if (!redisConfigured()) {
    json(res, 503, { error: 'leaderboard-not-configured' });
    return;
  }

  try {
    if (req.method === 'GET') {
      const result = await redis(['EVAL', READ_TOP, '2', SCORE_KEY, DATA_KEY]);
      const entries = (Array.isArray(result) ? result : []).map(value => {
        try { return JSON.parse(value); } catch { return null; }
      }).filter(Boolean);
      json(res, 200, { entries });
      return;
    }
    if (req.method !== 'POST') { json(res, 405, { error: 'method-not-allowed' }); return; }
    if (req.headers.origin !== FRONTEND_ORIGIN) { json(res, 403, { error: 'origin-not-allowed' }); return; }
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
      json(res, 415, { error: 'json-required' });
      return;
    }

    const body = await readBody(req);
    const playerId = String(body.playerId || '');
    const name = String(body.name || 'Player').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 12) || 'Player';
    const score = Number(body.score);
    const level = Number(body.level);
    const bots = Number(body.bots);
    const difficulty = String(body.difficulty || '');
    if (!/^[a-f\d]{32}$/i.test(playerId) || !Number.isSafeInteger(score) || score < 1 || score > 100_000_000 ||
        !Number.isInteger(level) || level < 1 || level > 10_000 || !Number.isInteger(bots) || bots < 1 || bots > 12 ||
        !['easy', 'medium', 'hard'].includes(difficulty)) {
      json(res, 400, { error: 'invalid-score' });
      return;
    }
    if (!rateAllowed(playerId)) { json(res, 429, { error: 'too-many-submissions' }); return; }

    const row = JSON.stringify({ playerId, name, score, level, bots, difficulty, updatedAt: new Date().toISOString() });
    await redis(['EVAL', SAVE_SCORE, '2', SCORE_KEY, DATA_KEY, playerId, String(score), row]);
    json(res, 200, { ok: true });
    return;
  } catch (error) {
    json(res, error.status || 503, { error: error.status ? error.message : 'leaderboard-unavailable' });
    return;
  }
});

const wss = new WebSocketServer({ server: srv, maxPayload: 1024 });
let n = 0;
function bc(o, except) {
  const s = JSON.stringify(o);
  wss.clients.forEach(c => { if (c !== except && c.readyState === 1) c.send(s); });
}
const num = (v, lo, hi) => Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : null;
wss.on('connection', ws => {
  if (wss.clients.size > MAX) { ws.close(); return; }
  ws.id = String(++n); ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join') ws.send(JSON.stringify({ t: 'welcome', id: ws.id }));
    else if (m.t === 's') {
      const x = num(m.x, -0.2, 1.2), y = num(m.y, -0.2, 1.2), r = num(m.r, 0.005, 0.4);
      if (x === null || y === null || r === null) return;
      bc({ t: 's', id: ws.id, x, y, r, n: String(m.n || 'Player').slice(0, 12) }, ws);
    } else if (m.t === 'eaten') {
      bc({ t: 'l', id: ws.id }, ws);
      const k = [...wss.clients].find(c => c.id === String(m.by));
      const r = num(m.r, 0.005, 0.3);
      if (k && r !== null) k.send(JSON.stringify({ t: 'ate', r }));
    }
  });
  ws.on('close', () => bc({ t: 'l', id: ws.id }, ws));
});
setInterval(() => wss.clients.forEach(c => { if (!c.alive) return c.terminate(); c.alive = false; c.ping(); }), 30000);
srv.listen(process.env.PORT || 8080, () => console.log('gulp server up'));
