// Tiny relay server for GULP online play. Free to host on Render.
const http = require('http');
const { WebSocketServer } = require('ws');
const MAX = 24;
const srv = http.createServer((q, r) => { r.writeHead(200); r.end('gulp server ok'); });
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
