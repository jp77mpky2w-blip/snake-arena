/* ============================================================
   贪吃蛇竞技场 · 局域网/公网 联机服务器（WebSocket 版）
   零依赖：Node 内置模块 + 自写 ws.js
   ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

let Game;
try {
  Game = require('./game.js');
} catch (e) {
  console.error('\n  缺少 game.js。start.command / server.js / game.js / index.html / ws.js 必须放在同一个文件夹。\n');
  process.exit(1);
}
const WS = require('./ws.js');

const ROOT = __dirname;
const START_PORT = Number(process.env.PORT || 3000);
const AUTO_OPEN = process.argv.includes('--open');

const MODES = { brawl: true, survival: true, casual: true, lab: true };
const worlds = {
  brawl: Game.createWorld({ mode: 'brawl' }),
  survival: Game.createWorld({ mode: 'survival' }),
  casual: Game.createWorld({ mode: 'normal' }),
  lab: Game.createWorld({ mode: 'lab' })
};

const clients = new Map();       // id -> { ws, mode, lastPong }
const cleanupTimers = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8'
};

/* ---------------- 静态文件 ---------------- */
function serveStatic(pathname, res) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try { rel = decodeURIComponent(rel); } catch (e) { /* ignore */ }
  const full = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }

  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
}

/* ---------------- WebSocket ---------------- */
function handleUpgrade(req, socket) {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  if (!WS.handshake(req, socket)) return;

  const mode = MODES[url.searchParams.get('mode')] ? url.searchParams.get('mode') : 'casual';
  const world = worlds[mode];
  const id = (url.searchParams.get('id') || ('p' + Math.random().toString(36).slice(2, 9))).slice(0, 24);
  const name = (url.searchParams.get('name') || '玩家').slice(0, 10);
  const sens = Number(url.searchParams.get('sens'));
  const skin = (url.searchParams.get('skin') || 'classic').slice(0, 16);

  const pending = cleanupTimers.get(id);
  if (pending) { clearTimeout(pending); cleanupTimers.delete(id); }

  const snake = Game.join(world, id, name, isNaN(sens) ? 0 : sens, skin);
  const entry = { mode, lastPong: Date.now() };
  let ws;

  ws = WS.bind(socket, {
    onMessage(text) {
      let d;
      try { d = JSON.parse(text); } catch (e) { return; }
      if (d.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', t: d.t }));
        return;
      }
      if (d.type === 'ready') {
        const sn = Game.findSnake(world, id);
        if (sn) sn.ready = !!d.ready;
        return;
      }
      if (d.type === 'lenmul') {
        const sn = Game.findSnake(world, id);
        if (sn && world.round.phase !== 'running' && Game.COMPETITIVE[world.mode]) {
          world.round.lenMul = Math.max(1, Math.min(5, Number(d.n) || 1));
        }
        return;
      }
      Game.setInput(world, id, Number(d.ang), !!d.boost, Number(d.sens), d.skin, Number(d.seq) || 0);
      entry.lastPong = Date.now();
    },
    onPong() { entry.lastPong = Date.now(); },
    onClose() {
      const c = clients.get(id);
      if (c && c.ws === ws) clients.delete(id);
      const t = setTimeout(() => {
        if (!clients.has(id)) Game.removeSnake(world, id);
        cleanupTimers.delete(id);
      }, 8000);
      cleanupTimers.set(id, t);
    }
  });

  entry.ws = ws;
  clients.set(id, entry);

  ws.send(JSON.stringify({
    type: 'welcome',
    id, name: snake.name, hue: snake.hue,
    arena: Game.ARENA_R, mode,
    players: world.snakes.filter(s => !s.isBot).length
  }));
}

/* ---------------- 其它接口 ---------------- */
function readJson(req, cb) {
  let body = '';
  req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
  req.on('end', () => { try { cb(JSON.parse(body)); } catch (e) { cb(null); } });
}

const ADMIN_KEY = process.env.ADMIN_KEY || '888888';

// 高雅音乐：只有输入管理员密码才下发
const PREMIUM_TRACKS = [
  { name: 'Super Mega Gay',          id: '3462300238' },
  { name: 'A Pretty Good Day',       id: '3462300226' },
  { name: 'Amazing Nipple',          id: '3462300227' },
  { name: 'Apple at Breakfast',      id: '3462299284' },
  { name: 'Belly Button Bluetooth',  id: '3462300229' },
  { name: 'I Trip On Them',          id: '3462300233' },
  { name: 'Nice to Meet You, Roach', id: '3462299291' },
  { name: 'The Forest of My Soul',   id: '3462299296' }
];
const CODES_FILE = path.join(ROOT, 'codes.json');
let codes = {};
try { codes = JSON.parse(fs.readFileSync(CODES_FILE, 'utf8')) || {}; } catch (e) { codes = {}; }
function saveCodes() { try { fs.writeFileSync(CODES_FILE, JSON.stringify(codes, null, 2)); } catch (e) {} }

function handleStatus(res) {
  const out = { ok: true, clients: clients.size, transport: 'websocket' };
  for (const key of Object.keys(worlds)) {
    const w = worlds[key];
    out[key] = {
      phase: w.round.phase, mode: w.mode, time: Math.round(w.time),
      arena: Math.round(w.arenaR),
      humans: w.snakes.filter(s => !s.isBot).length,
      ready: w.snakes.filter(s => !s.isBot && s.ready).length,
      bots: w.snakes.filter(s => s.isBot).length,
      orbs: w.orbs.length
    };
  }
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(out));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const p = url.pathname;

  if (p === '/status') return handleStatus(res);
  if (p === '/ping') { res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }

  // 电台：列出 music 目录里的音频
  if (p === '/music/list') {
    let files = [];
    try {
      files = fs.readdirSync(path.join(ROOT, 'music'))
        .filter(f => /\.(mp3|m4a|ogg|wav|flac|aac)$/i.test(f))
        .sort();
    } catch (e) { files = []; }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, files }));
  }

  if (p === '/perf' && req.method === 'POST') {
    readJson(req, d => {
      if (d) {
        try { fs.appendFileSync(path.join(ROOT, 'perf.log'), new Date().toISOString() + ' ' + JSON.stringify(d) + '\n'); } catch (e) {}
      }
      res.writeHead(204); res.end();
    });
    return;
  }

  // 音频代理：网易云直链会 302 到 http，HTTPS 页面会被拦截，这里转成同源流
  if (p === '/music/stream') {
    const id = (url.searchParams.get('id') || '').replace(/\D/g, '');
    if (!id) { res.writeHead(400); return res.end('bad id'); }
    const up = 'https://music.163.com/song/media/outer/url?id=' + id + '.mp3';
    const hdrs = { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://music.163.com/' };
    if (req.headers.range) hdrs['Range'] = req.headers.range;
    fetch(up, { headers: hdrs, redirect: 'follow' }).then(async function(r){
      if (!r.ok || !r.body) { res.writeHead(502); return res.end('upstream ' + r.status); }
      const h = {
        'Content-Type': r.headers.get('content-type') || 'audio/mpeg',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store'
      };
      const cr = r.headers.get('content-range'); if (cr) h['Content-Range'] = cr;
      const cl = r.headers.get('content-length'); if (cl) h['Content-Length'] = cl;
      res.writeHead(r.status === 206 ? 206 : 200, h);
      const { Readable } = require('stream');
      Readable.fromWeb(r.body).pipe(res);
    }).catch(function(){ try{ res.writeHead(502); res.end('fail'); }catch(e){} });
    return;
  }

  if (p === '/music/premium') {
    const ok = url.searchParams.get('key') === ADMIN_KEY;
    if (!ok) {
      // 轻微延迟，防止暴力试密码
      setTimeout(() => {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      }, 400);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, list: PREMIUM_TRACKS }));
  }

  if (p === '/admin/login' && req.method === 'POST') {
    return readJson(req, d => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: !!(d && String(d.key) === ADMIN_KEY) }));
    });
  }
  if (p === '/admin/code' && req.method === 'POST') {
    return readJson(req, d => {
      if (!d || String(d.key) !== ADMIN_KEY) { res.writeHead(403); return res.end('{"ok":false}'); }
      const code = String(d.code || '').trim().toUpperCase().slice(0, 24);
      if (!code) { res.writeHead(200); return res.end('{"ok":false,"msg":"代码不能为空"}'); }
      if (codes[code]) { res.writeHead(200); return res.end('{"ok":false,"msg":"这个码已经存在"}'); }
      codes[code] = {
        type: String(d.type || 'pulls'), amount: Math.max(1, Math.min(999, Number(d.amount) || 1)),
        uses: Math.max(1, Math.min(9999, Number(d.uses) || 1)), used: 0,
        skin: String(d.skin || '').slice(0, 16), created: Date.now()
      };
      saveCodes();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, code }));
    });
  }
  if (p === '/admin/codes') {
    const ok = url.searchParams.get('key') === ADMIN_KEY;
    const list = ok ? Object.keys(codes).map(k => Object.assign({ code: k }, codes[k])) : [];
    res.writeHead(ok ? 200 : 403, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok, list }));
  }
  if (p === '/redeem' && req.method === 'POST') {
    return readJson(req, d => {
      const code = String((d && d.code) || '').trim().toUpperCase();
      const c = codes[code];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (!c) return res.end(JSON.stringify({ ok: false, msg: '兑换码不存在' }));
      if (c.used >= c.uses) return res.end(JSON.stringify({ ok: false, msg: '这个码已经被兑完了' }));
      c.used++; saveCodes();
      res.end(JSON.stringify({ ok: true, type: c.type, amount: c.amount, skin: c.skin || '' }));
    });
  }

  serveStatic(p, res);
});

server.on('upgrade', (req, socket) => {
  try { handleUpgrade(req, socket); } catch (e) { try { socket.destroy(); } catch (e2) {} }
});

/* ---------------- 游戏循环 ---------------- */
let tickCount = 0;
let sendIdx = 0;
setInterval(() => {
  for (const key of Object.keys(worlds)) {
    try { Game.update(worlds[key], 1 / 60); } catch (e) { console.error('模拟出错:', key, e); }
  }

  tickCount++;
  if (tickCount % 3 === 0) return;              // 40Hz 快照（跳 1/3，另 2/3 都发）

  // 光点用独立计数器，避免和 40Hz 的跳帧规则互相干扰
  sendIdx++;
  const includeOrbs = (sendIdx % 14 === 0);      // 40 / 14 ≈ 2.9 Hz
  const groups = {};

  for (const [id, c] of clients) {
    if (!c.ws || !c.ws.isOpen) { clients.delete(id); continue; }
    const world = worlds[c.mode];
    if (!world) continue;

    let px = null, py = null;
    if (includeOrbs) {
      const sn = Game.findSnake(world, id);
      if (sn) { px = sn.x; py = sn.y; }
    }
    let payload;
    try { payload = JSON.stringify(Game.serialize(world, includeOrbs, px, py, id)); }
    catch (e) { continue; }

    if (!c.ws.send(payload)) clients.delete(id);
  }
}, 1000 / 60);

/* 心跳：25 秒没响应就断开 */
setInterval(() => {
  const now = Date.now();
  for (const [id, c] of clients) {
    if (now - c.lastPong > 25000) { try { c.ws.close(); } catch (e) {} clients.delete(id); }
    else c.ws.ping();
  }
}, 10000);

/* ---------------- 启动 ---------------- */
function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}
function openBrowser(url) {
  if (!AUTO_OPEN) return;
  const { exec } = require('child_process');
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
  exec(cmd + ' "' + url + '"', () => {});
}

function listen(port, attempt) {
  server.once('error', err => {
    if (err.code === 'EADDRINUSE' && attempt < 8) listen(port + 1, attempt + 1);
    else { console.error('启动失败:', err.message); process.exit(1); }
  });
  server.listen(port, '0.0.0.0', () => {
    const local = 'http://localhost:' + port;
    const ips = lanAddresses();
    console.log('');
    console.log('  ╭───────────────────────────────────────────────');
    console.log('  │  贪吃蛇 · 竞技场   （WebSocket 版）');
    console.log('  │');
    console.log('  │  本机打开：   ' + local);
    ips.forEach(ip => console.log('  │  朋友打开：   http://' + ip + ':' + port));
    console.log('  │');
    console.log('  │  传输：WebSocket（输入与状态同一条连接）');
    console.log('  │  按 Ctrl+C 停止');
    console.log('  ╰───────────────────────────────────────────────');
    console.log('');
    openBrowser(local);
  });
}

listen(START_PORT, 0);
process.on('SIGINT', () => { console.log('\n服务器已停止。'); process.exit(0); });