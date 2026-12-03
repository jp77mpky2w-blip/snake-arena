/* ============================================================
   共享模拟：浏览器和 Node 都能跑
   三种模式：
     normal   普通（人机 / 可离线）
     brawl    乱斗（无机器人，≥3 人准备，活到最后，场地收缩）
     survival 生存（5 分钟，比长度，死了清零）
   ============================================================ */
var Game = (function(){
'use strict';

var TAU = Math.PI*2;
var ARENA_R = 1725;          // 场地比原来大 1.5 倍
var ARENA_MIN = 560;
var BOT_COUNT = 9;
var ORB_TARGET = 650;
var SURV_ORB_TARGET = 260;   // 生存模式豆子少一些，尸体仍是主要来源

var ROUND_TIME = 300;        // 生存一局 5 分钟
var COUNTDOWN = 4;
var END_TIME = 14;
var BRAWL_BASE_LEN = 27;     // 初始 18 × 1.5
var BRAWL_NEED = 3;
var COMPETITIVE = { brawl:true, survival:true };   // 纯真人竞技，无 AI
var SHRINK_START = 60;       // 第 1 分钟开始收缩
var SHRINK_EVERY = 30;       // 每 30 秒
var SHRINK_FACTOR = 0.94;
var FIXED_LEN = 22;
var BOOST_MIN_LEN = 10;    // 低于这个长度不能加速
var BOOST_DRAIN = 4.5;     // 加速每秒消耗的长度

var SHIELD_TIME = 7;
var SPEED_TIME = 6;
var SHRINK_TIME = 8;
var PU_MAX = { normal: 3, brawl: 5, survival: 6 };

var MODE_NORMAL = 'normal';
var MODE_BRAWL = 'brawl';
var MODE_SURV = 'survival';
var MODE_CASUAL = 'casual';   // 联机普通
var MODE_LAB = 'lab';         // 潮汐实验场

function isFree(w){ return w.mode === MODE_NORMAL || w.mode === MODE_CASUAL || w.mode === MODE_LAB; }

var clamp = function(v,a,b){ return v<a?a:(v>b?b:v); };
var rand = function(a,b){ return a + Math.random()*(b-a); };
function normAngle(a){
  a = (a + Math.PI) % TAU;
  if(a < 0) a += TAU;
  return a - Math.PI;
}

var BOT_NAMES = ['阿青','小满','铁蛋','玄烛','汤圆','老K','糯米','三七','青提','麻薯'];
var BOT_HUES  = [200, 275, 335, 28, 55, 240, 310, 95];
var PLAYER_HUES = [165, 320, 45, 210, 285, 15, 130, 260];

var botNameIdx = 0;
var playerHueIdx = 0;
var botSeq = 0;

function radiusFor(len){
  return 7.6 + Math.min(9.6, Math.pow(Math.max(8, len), 0.42) * 0.86);
}

function refreshStats(s, now){
  var t = (now === undefined) ? 1e18 : now;
  var shr = (s.shrinkUntil && s.shrinkUntil > t) ? 0.58 : 1;
  s.r = radiusFor(s.len) * shr;
  s.spacing = s.r * 0.55;

  var base = s.isBot
    ? Math.max(2.3, 3.9 - Math.min(1.3, s.len * 0.006))
    : 4.4 - Math.min(1.5, s.len * 0.008);

  s.turnRate = base * (s.isBot ? 1 : (1 + (s.sens || 0) * 1.5));
}

function initPath(s){
  s.path = [];
  var total = s.len * s.spacing + 320;
  for(var d=0; d<total; d+=3){
    s.path.push({ x: s.x - Math.cos(s.angle)*d, y: s.y - Math.sin(s.angle)*d });
  }
}

function buildBody(s){
  var n = Math.max(2, s.len|0);
  var pts = [{x:s.x, y:s.y}];
  var px = s.x, py = s.y;
  var need = s.spacing, acc = 0;
  var path = s.path;

  for(var i=0; i<path.length && pts.length<n; i++){
    var q = path[i];
    var dx = q.x-px, dy = q.y-py;
    var d = Math.sqrt(dx*dx+dy*dy);
    if(d < 1e-6) continue;
    while(acc + d >= need && pts.length < n){
      var t = (need-acc)/d;
      pts.push({x: px+dx*t, y: py+dy*t});
      need += s.spacing;
    }
    acc += d;
    px = q.x; py = q.y;
  }
  while(pts.length < n){
    var a = pts[pts.length-1];
    pts.push({x: a.x - Math.cos(s.angle)*s.spacing, y: a.y - Math.sin(s.angle)*s.spacing});
  }
  s.body = pts;
}

function makeSnake(w, o){
  var s = {
    id: o.id, name: o.name, hue: o.hue, isBot: !!o.isBot,
    x: o.x, y: o.y, angle: o.angle, len: o.len, speed: o.speed,
    r: 0, spacing: 0, turnRate: 0,
    path: [], body: [],
    boost: false, wantBoost: false, boostDrop: 0,
    dead: false, inputAng: o.angle,
    think: 0, steer: o.angle, wander: Math.random()*10,
    lastInput: w.time, spawnGuard: w.time + 2.5,
    sens: 0, ready: false, skin: o.skin || 'classic',
    score: 0, kills: 0, deaths: 0,
    shieldUntil: 0, speedUntil: 0, shrinkUntil: 0,
    respawnAt: 0
  };
  refreshStats(s, w.time);
  initPath(s);
  buildBody(s);
  w.snakes.push(s);
  return s;
}

function findSnake(w, id){
  for(var i=0;i<w.snakes.length;i++){
    if(w.snakes[i].id === id) return w.snakes[i];
  }
  return null;
}

function farFromAll(w, x, y, min){
  for(var i=0;i<w.snakes.length;i++){
    var s = w.snakes[i];
    if(s.dead) continue;
    var dx = x-s.x, dy = y-s.y;
    if(dx*dx+dy*dy < min*min) return false;
  }
  return true;
}

function addBot(w){
  var x = 0, y = 0;
  for(var k=0;k<40;k++){
    var a = Math.random()*TAU;
    var r = 260 + Math.sqrt(Math.random())*(w.arenaR-540);
    x = Math.cos(a)*r;
    y = Math.sin(a)*r;
    if(farFromAll(w, x, y, 260)) break;
  }
  return makeSnake(w, {
    id: 'bot_' + (++botSeq),
    name: BOT_NAMES[botNameIdx++ % BOT_NAMES.length],
    hue: BOT_HUES[(Math.random()*BOT_HUES.length)|0],
    x: x, y: y,
    angle: Math.random()*TAU,
    len: rand(16, 58),
    speed: rand(168, 198),
    isBot: true
  });
}

function lenForMode(w, isBot){
  if(w.mode === MODE_SURV) return FIXED_LEN;
  if(w.mode === MODE_CASUAL || w.mode === MODE_LAB) return isBot ? rand(16, 50) : 18;
  if(w.mode === MODE_BRAWL) return BRAWL_BASE_LEN * (w.round.lenMul || 1);
  return isBot ? rand(16, 50) : 18;
}

function join(w, id, name, sens, skin){
  var exist = findSnake(w, id);
  if(exist){
    if(typeof sens === 'number' && isFinite(sens)) exist.sens = clamp(sens, 0, 1);
    return exist;
  }

  var a = Math.random()*TAU;
  var r = 120 + Math.random()*200;
  for(var k=0;k<20;k++){
    a = Math.random()*TAU;
    r = 100 + Math.random()*260;
    if(farFromAll(w, Math.cos(a)*r, Math.sin(a)*r, 190)) break;
  }

  var s = makeSnake(w, {
    id: id,
    name: String(name || '玩家').slice(0, 10) || '玩家',
    hue: PLAYER_HUES[playerHueIdx++ % PLAYER_HUES.length],
    x: Math.cos(a)*r,
    y: Math.sin(a)*r,
    angle: a + Math.PI,
    len: lenForMode(w, false),
    speed: 205,
    isBot: false
  });
  if(typeof sens === 'number' && isFinite(sens)) s.sens = clamp(sens, 0, 1);
  if(skin) s.skin = String(skin).slice(0, 16);
  if(w.mode === MODE_SURV) s.score = Math.floor(s.len);
  refreshStats(s, w.time);
  return s;
}

function removeSnake(w, id){
  for(var i=w.snakes.length-1;i>=0;i--){
    if(w.snakes[i].id === id){
      var s = w.snakes[i];
      if(!s.isBot){
        // 记住最后一个离开的人：全员退出时算他赢
        w.round.lastHuman = { id: s.id, n: s.name, sc: Math.round(s.score) };
      }
      w.snakes.splice(i,1);
    }
  }
}

function setInput(w, id, ang, boost, sens, skin, seq){
  var s = findSnake(w, id);
  if(!s) return;
  // 网络乱序保护：比已处理的更旧的输入直接丢弃
  if(seq){
    if(s._lastSeq && seq <= s._lastSeq) return;
    s._lastSeq = seq;
  }
  if(typeof ang === 'number' && isFinite(ang)) s.inputAng = ang;
  s.wantBoost = !!boost;
  s.lastInput = w.time;
  if(typeof sens === 'number' && isFinite(sens)) s.sens = clamp(sens, 0, 1);
  if(skin) s.skin = String(skin).slice(0, 16);
}

function setReady(w, id, v){
  var s = findSnake(w, id);
  if(s && !s.isBot) s.ready = !!v;
}

function setLenMul(w, n){
  n = clamp(Math.round(n), 1, 5);
  if(w.mode === MODE_BRAWL && w.round.phase !== 'running') w.round.lenMul = n;
  return w.round.lenMul;
}

/* ---------- 统计 ---------- */
function humanCount(w){
  var n = 0;
  for(var i=0;i<w.snakes.length;i++) if(!w.snakes[i].isBot) n++;
  return n;
}
function aliveCount(w){
  var n = 0;
  for(var i=0;i<w.snakes.length;i++) if(!w.snakes[i].dead) n++;
  return n;
}
function readyCount(w){
  var n = 0;
  for(var i=0;i<w.snakes.length;i++){
    var s = w.snakes[i];
    if(!s.isBot && s.ready) n++;
  }
  return n;
}
function clearReady(w){
  for(var i=0;i<w.snakes.length;i++) w.snakes[i].ready = false;
}

/* ---------- 一局 ---------- */
function placeSnake(w, s, len){
  var a = Math.random()*TAU;
  var r = 140 + Math.sqrt(Math.random())*(w.arenaR*0.55);
  s.x = Math.cos(a)*r;
  s.y = Math.sin(a)*r;
  s.angle = Math.atan2(-s.y, -s.x);
  s.len = len;
  s.dead = false;
  s.boost = false;
  s.wantBoost = false;
  s.boostDrop = 0;
  s.shieldUntil = 0;
  s.speedUntil = 0;
  s.shrinkUntil = 0;
  s.spawnGuard = w.time + 2.5;
  s.path = [];
  s.body = [];
  refreshStats(s, w.time);
  initPath(s);
  buildBody(s);
}

function startRound(w){
  var r = w.round;
  w.arenaR = ARENA_R;
  r.phase = 'running';
  r.result = null;
  r.t = 0;
  r.startedAt = w.time;
  r.nextShrink = w.time + SHRINK_START;
  r.shrinkStep = 0;
  r.endsAt = (w.mode === MODE_SURV) ? (w.time + ROUND_TIME) : Infinity;

  w.orbs = [];
  w.powerups = [];
  w.puSeq = 0;
  w.puTimer = 0;
  w.deathOrder = [];

  var i;
  for(i=0;i<w.snakes.length;i++){
    var s = w.snakes[i];
    if(!s.isBot && COMPETITIVE[w.mode] && !s.ready){
      // 没准备的先旁观：不参与这一局
      s.dead = true;
      s.score = 0;
      continue;
    }
    s.score = 0;
    s.kills = 0;
    s.deaths = 0;
    if(!s.isBot && !s.dead && s.path && s.path.length){
      // 玩家保持准备阶段站的位置，开局不传送，直接开始移动
      s.len = lenForMode(w, s.isBot);
      refreshStats(s, w.time);
      s.spawnGuard = w.time + 2.5;
      s.boost = false;
      s.shieldUntil = 0;
      buildBody(s);
    }else{
      placeSnake(w, s, lenForMode(w, s.isBot));
    }
    if(w.mode === MODE_SURV) s.score = Math.floor(s.len);
  }

  if(!COMPETITIVE[w.mode]){
    var bots = 0;
    for(i=0;i<w.snakes.length;i++) if(w.snakes[i].isBot && !w.snakes[i].dead) bots++;
    for(i=bots;i<BOT_COUNT;i++) addBot(w);
  }

  var orbCount = (w.mode === MODE_SURV) ? SURV_ORB_TARGET : ORB_TARGET;
  for(i=0;i<orbCount;i++) spawnRandomOrb(w);
  for(i=0;i<4;i++) spawnPowerup(w);

  w.events.push({ type:'round', phase:'start', mode:w.mode });
}

function computeResult(w){
  var r = w.round;
  var list = [];

  if(w.mode === MODE_BRAWL){
    var alive = [], dead = [];
    for(var i=0;i<w.snakes.length;i++){
      var s = w.snakes[i];
      if(s.isBot) continue;
      (s.dead ? dead : alive).push(s);
    }
    alive.sort(function(a,b){ return b.len - a.len; });
    dead.sort(function(a,b){
      return w.deathOrder.indexOf(b.id) - w.deathOrder.indexOf(a.id);
    });
    list = alive.concat(dead);
  }else{
    list = w.snakes.slice().sort(function(a,b){
      if(b.score !== a.score) return b.score - a.score;
      if(a.dead !== b.dead) return a.dead ? 1 : -1;
      return w.deathOrder.indexOf(b.id) - w.deathOrder.indexOf(a.id);
    });
  }

  var top = [];
  for(var k=0;k<list.length && k<8;k++){
    var x = list[k];
    top.push({
      id: x.id,
      n: x.name,
      sc: Math.round(x.score),
      k: x.kills,
      l: Math.floor(x.len),
      a: x.dead ? 0 : 1,
      bot: x.isBot ? 1 : 0
    });
  }
  return { m: w.mode, rid: Math.round(w.time*1000), win: top.length ? top[0].n : '—', top: top };
}

function endRound(w){
  var r = w.round;
  if(r.phase !== 'running') return;
  r.phase = 'ended';
  r.t = END_TIME;
  r.result = computeResult(w);
  w.events.push({ type:'round', phase:'end', result:r.result });
}

function shrinkArena(w){
  var nr = Math.max(ARENA_MIN, w.arenaR * SHRINK_FACTOR);
  if(nr >= w.arenaR - 1) return;
  w.arenaR = nr;

  for(var i=0;i<w.snakes.length;i++){
    var s = w.snakes[i];
    if(s.dead) continue;
    var d = Math.sqrt(s.x*s.x + s.y*s.y);
    var lim = Math.max(20, w.arenaR - s.r - 26);
    if(d > lim){
      s.x = s.x/d*lim;
      s.y = s.y/d*lim;
    }
  }
  // 场地缩小后，落在新边界外的豆子/道具不可达也看不见，直接清掉让系统重新补
  var lim2 = w.arenaR - 30;
  for(var k=w.orbs.length-1;k>=0;k--){
    var o = w.orbs[k];
    if(o.x*o.x + o.y*o.y > lim2*lim2) w.orbs.splice(k,1);
  }
  for(var q=w.powerups.length-1;q>=0;q--){
    var pu = w.powerups[q];
    if(pu.x*pu.x + pu.y*pu.y > lim2*lim2) w.powerups.splice(q,1);
  }

  w.round.shrinkStep++;
  w.events.push({ type:'shrink', r: Math.round(w.arenaR), step: w.round.shrinkStep });
}

/* 没有真人时把对局整体重置，下次进来是全新一场 */
function resetMatch(w){
  var r = w.round, i;
  r.phase = 'lobby';
  r.t = 0;
  r.result = null;
  r.endsAt = Infinity;
  r.startedAt = 0;
  r.nextShrink = 1e9;
  r.shrinkStep = 0;
  w.arenaR = ARENA_R;
  w.deathOrder = [];
  clearReady(w);
  for(i=0;i<w.snakes.length;i++){
    var s = w.snakes[i];
    if(s.isBot) continue;
    placeSnake(w, s, lenForMode(w, false));
  }
  var orbCount = (w.mode === MODE_SURV) ? SURV_ORB_TARGET : ORB_TARGET;
  w.orbs = [];
  w.powerups = [];
  for(i=0;i<orbCount;i++) spawnRandomOrb(w);
  for(i=0;i<4;i++) spawnPowerup(w);
  w.events.push({ type:'round', phase:'lobby', mode:w.mode, reset:1 });
}

function updateRound(w, dt){
  var r = w.round;
  var i;

  if(isFree(w)){ r.phase = 'running'; return; }

  // 竞技模式：一个真人都没有就整场重置，避免留下半局
  if(COMPETITIVE[w.mode] && humanCount(w) === 0 && r.phase !== 'lobby'){
    resetMatch(w);
    return;
  }

  if(COMPETITIVE[w.mode]){
    if(r.phase === 'lobby'){
      if(readyCount(w) >= BRAWL_NEED){ r.phase = 'countdown'; r.t = COUNTDOWN; }
      return;
    }
    if(r.phase === 'countdown'){
      r.t -= dt;
      if(r.t <= 0) startRound(w);
      return;
    }
    if(r.phase === 'running'){
      if(aliveCount(w) <= 1){ endRound(w); return; }
      if(w.time >= r.nextShrink){
        if(w.arenaR <= ARENA_MIN + 1){ r.nextShrink = w.time + 99999; }
        else { shrinkArena(w); r.nextShrink = w.time + SHRINK_EVERY; }
      }
      if(w.mode === MODE_SURV && w.time >= r.endsAt) endRound(w);
      return;
    }
    if(r.phase === 'ended'){
      r.t -= dt;
      if(r.t <= 0) resetMatch(w);
      return;
    }
    return;
  }

  if(w.mode === MODE_BRAWL){
    if(r.phase === 'lobby'){
      if(readyCount(w) >= BRAWL_NEED){ r.phase = 'countdown'; r.t = 5; }
      return;
    }
    if(r.phase === 'countdown'){
      r.t -= dt;
      if(r.t <= 0) startRound(w);
      return;
    }
    if(r.phase === 'running'){
      if(humanCount(w) > 0 && aliveCount(w) <= 1){ endRound(w); return; }
      if(w.time >= r.nextShrink){
        if(w.arenaR <= ARENA_MIN + 1){ r.nextShrink = w.time + 99999; }
        else { shrinkArena(w); r.nextShrink = w.time + SHRINK_EVERY; }
      }
      return;
    }
    if(r.phase === 'ended'){
      r.t -= dt;
      if(r.t <= 0){
        r.phase = 'lobby';
        clearReady(w);
        for(i=0;i<w.snakes.length;i++){
          if(!w.snakes[i].isBot){ placeSnake(w, w.snakes[i], lenForMode(w, false)); }
        }
      }
    }
    return;
  }

  // survival
  if(r.phase === 'idle'){
    if(humanCount(w) > 0){ r.phase = 'countdown'; r.t = COUNTDOWN; }
    return;
  }
  if(r.phase === 'countdown'){
    r.t -= dt;
    if(r.t <= 0) startRound(w);
    return;
  }
  if(r.phase === 'running'){
    if(w.time >= r.endsAt){ endRound(w); return; }
    if(w.time >= r.nextShrink){
      if(w.arenaR <= ARENA_MIN + 1){ r.nextShrink = w.time + 99999; }
      else { shrinkArena(w); r.nextShrink = w.time + SHRINK_EVERY; }
    }
    return;
  }
  if(r.phase === 'ended'){
    r.t -= dt;
    if(r.t <= 0){ r.phase = 'countdown'; r.t = COUNTDOWN; r.result = null; }
  }
}

/* ---------- 更新 ---------- */
/* ---------- 可复用：蛇头推进与轨迹采样（服务端与客户端预测共用） ---------- */

/* 推进蛇头：转向 + 前进 + 场地约束（不做致死判定，调用方处理） */
function advanceHead(s, targetAng, dt, opts){
  opts = opts || {};
  var maxTurn = s.turnRate * dt * (s.boost ? 0.82 : 1);
  s.angle += clamp(normAngle(targetAng - s.angle), -maxTurn, maxTurn);
  var spd = (opts.exactSpeed !== undefined)
    ? opts.exactSpeed
    : s.speed * (s.boost ? 1.85 : 1) * (opts.speedMul || 1);
  s.x += Math.cos(s.angle)*spd*dt;
  s.y += Math.sin(s.angle)*spd*dt;
  return spd;
}

/* 记录轨迹点（与服务器同样的规则） */
function pushPathPoint(s){
  var p0 = s.path[0];
  if(!p0){ s.path.unshift({x:s.x, y:s.y}); return; }
  var dx = s.x-p0.x, dy = s.y-p0.y;
  if(dx*dx + dy*dy > 6.25){
    s.path.unshift({x:s.x, y:s.y});
    var maxPts = Math.ceil((s.len*s.spacing + 220)/1.6);
    if(s.path.length > maxPts) s.path.length = maxPts;
  }
}

/* 用服务器给的一条折线（头→尾）初始化轨迹：按 3px 加密，供采样使用 */
function pathFromBody(body, len){
  var out = [];
  if(!body || body.length < 2) return out;
  var step = 3;
  for(var i=1;i<body.length;i++){
    var ax = body[i-1][0], ay = body[i-1][1];
    var bx = body[i][0],   by = body[i][1];
    var dx = bx-ax, dy = by-ay;
    var d = Math.sqrt(dx*dx + dy*dy);
    if(d < 1e-6) continue;
    var n = Math.max(1, Math.round(d/step));
    for(var k=0;k<n;k++){
      var t = k/n;
      out.push({ x: ax + dx*t, y: ay + dy*t });
    }
  }
  var last = body[body.length-1];
  out.push({ x: last[0], y: last[1] });
  return out;
}

/* 长度变化时，沿轨迹重新采样出新的身体 */
function rebuildBody(s){
  buildBody(s);
}

function updateSnake(w, s, dt){
  var target = s.isBot ? s.steer : s.inputAng;
  var speedMul = (s.speedUntil > w.time ? 1.4 : 1) * zoneSpeed(w, s);
  s._spd = advanceHead(s, target, dt, { speedMul: speedMul });

  var d = Math.sqrt(s.x*s.x + s.y*s.y);
  if(d > w.arenaR - s.r*0.6){
    killSnake(w, s, null, 'wall');
    return;
  }
  pushPathPoint(s);
  buildBody(s);
}

function thinkBot(w, s){
  var tx = Math.cos(s.angle), ty = Math.sin(s.angle);
  var best = null, bd = 520*520;

  for(var i=0;i<w.orbs.length;i+=2){
    var o = w.orbs[i];
    var dx = o.x-s.x, dy = o.y-s.y;
    var d2 = dx*dx+dy*dy;
    if(d2 < bd){ bd = d2; best = o; }
  }

  var targetPu = null, pud = 300*300;
  for(var q=0;q<w.powerups.length;q++){
    var pu = w.powerups[q];
    var pdx = pu.x-s.x, pdy = pu.y-s.y;
    var pd2 = pdx*pdx+pdy*pdy;
    if(pd2 < pud){ pud = pd2; targetPu = pu; }
  }

  if(targetPu && pud < bd){
    var pd = Math.sqrt(pud) || 1;
    tx += (targetPu.x-s.x)/pd * 1.2;
    ty += (targetPu.y-s.y)/pd * 1.2;
  }else if(best){
    var d = Math.sqrt(bd) || 1;
    tx += (best.x-s.x)/d * 1.25;
    ty += (best.y-s.y)/d * 1.25;
  }else{
    tx += Math.cos(w.time*0.5 + s.wander)*0.7;
    ty += Math.sin(w.time*0.5 + s.wander)*0.7;
  }

  for(var k=0;k<w.snakes.length;k++){
    var o2 = w.snakes[k];
    if(o2 === s || o2.dead) continue;
    if(Math.abs(o2.x-s.x) > 560 || Math.abs(o2.y-s.y) > 560) continue;
    var body = o2.body;
    for(var j=0;j<body.length;j+=4){
      var p = body[j];
      var px = s.x-p.x, py = s.y-p.y;
      var p2 = px*px+py*py;
      if(p2 < 190*190 && p2 > 1){
        var pd3 = Math.sqrt(p2);
        var wgt = (1 - pd3/190) * 3.2;
        tx += px/pd3*wgt;
        ty += py/pd3*wgt;
      }
    }
  }

  var dc = Math.sqrt(s.x*s.x + s.y*s.y);
  var edge = w.arenaR - 420;
  if(dc > edge && dc > 1){
    var ww = (dc-edge)/420 * 4.4;
    tx += -s.x/dc*ww;
    ty += -s.y/dc*ww;
  }

  s.steer = Math.atan2(ty, tx);
}

function addOrb(w, x, y, value){
  var o = {
    x: x, y: y, value: value,
    r: 2.9 + Math.min(2.4, value*0.75) + Math.random()*0.9,
    hue: [45, 165, 320, 195, 85][(Math.random()*5)|0],
    vx: 0, vy: 0
  };
  w.orbs.push(o);
  return o;
}

function spawnRandomOrb(w){
  var a = Math.random()*TAU;
  var r = Math.sqrt(Math.random())*(w.arenaR-40);
  addOrb(w, Math.cos(a)*r, Math.sin(a)*r, Math.random() < 0.22 ? 2 : 1);
}

function spawnPowerup(w){
  var a = Math.random()*TAU;
  var r = 160 + Math.sqrt(Math.random())*(w.arenaR-300);
  w.powerups.push({
    id: ++w.puSeq,
    x: Math.cos(a)*r,
    y: Math.sin(a)*r,
    type: (Math.random()*3)|0,
    born: w.time
  });
}

function eatOrbs(w){
  for(var i=w.orbs.length-1; i>=0; i--){
    var o = w.orbs[i];
    for(var j=0;j<w.snakes.length;j++){
      var s = w.snakes[j];
      if(s.dead) continue;
      var dx = o.x-s.x, dy = o.y-s.y;
      var rr = s.r + o.r + 4;
      if(dx*dx+dy*dy < rr*rr){
        s.len += o.value*1.25;
        s.score += o.value*10;
        refreshStats(s, w.time);
        if(w.mode === MODE_SURV) s.score = Math.floor(s.len);
        w.orbs.splice(i,1);
        break;
      }
    }
  }
}

function grabPowerups(w){
  for(var i=w.powerups.length-1;i>=0;i--){
    var p = w.powerups[i];
    var taken = false;
    for(var j=0;j<w.snakes.length;j++){
      var s = w.snakes[j];
      if(s.dead) continue;
      var dx = p.x-s.x, dy = p.y-s.y;
      var rr = s.r + 18;
      if(dx*dx+dy*dy < rr*rr){
        if(p.type === 0) s.shieldUntil = w.time + SHIELD_TIME;
        else if(p.type === 1) s.speedUntil = w.time + SPEED_TIME;
        else s.shrinkUntil = w.time + SHRINK_TIME;
        refreshStats(s, w.time);
        w.events.push({ type:'power', id:s.id, t:p.type });
        taken = true;
        break;
      }
    }
    if(taken) w.powerups.splice(i,1);
  }
}

function killSnake(w, s, killer, cause){
  if(s.dead) return;
  s.dead = true;
  s.deaths++;
  s.respawnAt = w.time + 3;

  if(w.mode === MODE_SURV) s.score = 0;

  if(killer && killer !== s){
    killer.kills++;
    if(w.mode !== MODE_SURV) killer.score += 30;
  }
  w.deathOrder.push(s.id);

  // 尸体变成食物（生存模式里是唯一的食物来源）
  if(w.mode !== MODE_SURV || true){
    var n = clamp(Math.floor(s.len/2), 8, 60);
    var step = Math.max(1, Math.floor(s.body.length/n));
    for(var i=0;i<s.body.length;i+=step){
      var p = s.body[i];
      var o = addOrb(w, p.x, p.y, 2);
      var a = Math.random()*TAU, sp = rand(20, 120);
      o.vx = Math.cos(a)*sp;
      o.vy = Math.sin(a)*sp;
    }
  }

  w.events.push({
    type: 'death',
    id: s.id,
    name: s.name,
    by: killer ? killer.name : '边界',
    byId: killer ? killer.id : '',
    x: Math.round(s.x),
    y: Math.round(s.y),
    hue: s.hue,
    respawn: isFree(w) ? 1 : 0,
    wall: cause === 'wall' ? 1 : 0
  });
  if(w.events.length > 60) w.events.shift();
}

function checkCollisions(w){
  var n = w.snakes.length, i, j, k;

  // 先算身体包围盒：头到头的距离无法代表一条长蛇的范围
  var boxes = new Array(n);
  for(i=0;i<n;i++){
    var sn = w.snakes[i];
    if(sn.dead){ boxes[i] = null; continue; }
    var b = sn.body, mnx = 1e9, mny = 1e9, mxx = -1e9, mxy = -1e9;
    for(k=0;k<b.length;k++){
      var q = b[k];
      if(q.x < mnx) mnx = q.x;
      if(q.x > mxx) mxx = q.x;
      if(q.y < mny) mny = q.y;
      if(q.y > mxy) mxy = q.y;
    }
    boxes[i] = { mnx:mnx, mny:mny, mxx:mxx, mxy:mxy };
  }

  for(i=0;i<n;i++){
    var a = w.snakes[i];
    if(a.dead || !boxes[i]) continue;
    if(a.shieldUntil > w.time) continue;

    for(j=0;j<n;j++){
      if(i === j) continue;
      var b2 = w.snakes[j];
      if(b2.dead || !boxes[j]) continue;
      if(a.spawnGuard > w.time || b2.spawnGuard > w.time) continue;

      var rr = (a.r + b2.r) * 0.82;
      var bx = boxes[j];
      // 用对方身体的包围盒粗筛（范围判断，半径不变）
      if(a.x + rr < bx.mnx || a.x - rr > bx.mxx ||
         a.y + rr < bx.mny || a.y - rr > bx.mxy) continue;

      var rr2 = rr*rr, hit = false;
      var body2 = b2.body;
      for(k=0;k<body2.length;k++){
        var p = body2[k];
        var dx = p.x - a.x, dy = p.y - a.y;
        if(dx*dx + dy*dy < rr2){ hit = true; break; }
      }
      if(hit){ killSnake(w, a, b2, 'body'); break; }
    }
  }
}

function simulate(w, dt){
  var r = w.round;
  if(w.zones){
    for(var zi=0; zi<w.zones.length; zi++){
      var z = w.zones[zi];
      z.x = z.ox + Math.cos(w.time*z.sp + z.ph)*z.rad;
      z.y = z.oy + Math.sin(w.time*z.sp*1.3 + z.ph)*z.rad*0.7;
    }
  }
  var i, s;
  // 准备阶段（大厅/倒计时）完全冻结：不移动、不转向，开局时不会被拉回原位
  var canMove = isFree(w) || (r.phase === 'running');

  for(i=0;i<w.snakes.length;i++){
    s = w.snakes[i];
    if(s.dead) continue;
    refreshStats(s, w.time);
    if(!canMove) continue;

    if(s.isBot){
      s.think -= dt;
      if(s.think <= 0){
        s.think = 0.1 + Math.random()*0.07;
        thinkBot(w, s);
      }
    }else{
      s.boost = s.wantBoost && (w.mode === MODE_BRAWL || s.len > BOOST_MIN_LEN);
      if(s.boost && w.mode !== MODE_BRAWL){
        s.len -= BOOST_DRAIN*dt;
        s.boostDrop -= dt;
        if(s.boostDrop <= 0){
          s.boostDrop = 0.2;
          var tail = s.body[s.body.length-1];
          if(tail) addOrb(w, tail.x, tail.y, 1);
        }
        if(s.len < BOOST_MIN_LEN) s.boost = false;
      }
    }
    updateSnake(w, s, dt);
    if(s.dead) continue;
    if(w.mode === MODE_SURV) s.score = Math.floor(s.len);
  }

  eatOrbs(w);
  grabPowerups(w);
  checkCollisions(w);

  {
    var cap = (w.mode === MODE_SURV) ? SURV_ORB_TARGET : ORB_TARGET;
    w.orbTimer = (w.orbTimer || 0) - dt;
    if(w.orbTimer <= 0){
      w.orbTimer = 0.05;
      if(w.orbs.length < cap) spawnRandomOrb(w);
    }
  }

  var maxPu = PU_MAX[w.mode] || 3;
  if(w.powerups.length < maxPu){
    w.puTimer = (w.puTimer || 0) - dt;
    if(w.puTimer <= 0){
      w.puTimer = 2.2;
      spawnPowerup(w);
    }
  }

  for(i=0;i<w.orbs.length;i++){
    var ob = w.orbs[i];
    if(ob.vx || ob.vy){
      ob.x += ob.vx*dt;
      ob.y += ob.vy*dt;
      ob.vx *= 0.94;
      ob.vy *= 0.94;
      if(Math.abs(ob.vx) < 1) ob.vx = 0;
      if(Math.abs(ob.vy) < 1) ob.vy = 0;
    }
  }

  // 普通模式：死了 3 秒复活
  if(isFree(w)){
    for(i=0;i<w.snakes.length;i++){
      s = w.snakes[i];
      if(s.dead && w.time >= s.respawnAt){
        placeSnake(w, s, lenForMode(w, s.isBot));
      }
    }
  }
}

function update(w, dt){
  w.time += dt;

  if(!isFree(w)){
    updateRound(w, dt);
    if(w.round.phase !== 'running'){
      return;
    }
  }else{
    w.round.phase = 'running';
  }

  // 所有人都退了：最后离开的人默认获胜
  if(w.mode !== MODE_NORMAL && w.round.phase === 'running' &&
     humanCount(w) === 0 && w.round.lastHuman){
    var lh = w.round.lastHuman;
    w.round.phase = 'ended';
    w.round.t = END_TIME;
    w.round.result = {
      m: w.mode,
      rid: Math.round(w.time*1000),
      win: lh.n,
      top: [{ id: lh.id, n: lh.n, sc: lh.sc, k: 0, l: 0, a: 1, bot: 0 }]
    };
    w.round.lastHuman = null;
    w.events.push({ type:'round', phase:'end', result:w.round.result });
    return;
  }

  if(!isFree(w) && humanCount(w) === 0){
    w.emptySince = (w.emptySince || 0) + dt;
    if(!COMPETITIVE[w.mode] && w.emptySince > 30 && w.round.phase === 'running'){
      w.round.phase = 'idle';
      w.round.result = null;
      w.emptySince = 0;
      return;
    }
  }else{
    w.emptySince = 0;
  }

  simulate(w, dt);
}

function serialize(w, includeOrbs, cx, cy, viewerId){
  var snakes = [];
  for(var i=0;i<w.snakes.length;i++){
    var s = w.snakes[i];
    if(s.dead){
      snakes.push({
        id: s.id, n: s.name, h: s.hue, l: Math.floor(s.len),
        r: 0, a: 0, b: [], bn: 0, st: 1, bo: 0, bot: s.isBot ? 1 : 0,
        sc: Math.round(s.score), k: s.kills, sh:0, sp:0, sz:0, d: 1,
        rdy: s.ready ? 1 : 0, sk: s.skin
      });
      continue;
    }
    // 自己的蛇发全量点（预测要用），别人的抽稀（带采样间隔与原始点数）
    var isViewer = (viewerId && s.id === viewerId);
    var total = s.body.length;
    var step = isViewer ? 1 : (total > 90 ? 3 : (total > 24 ? 2 : 1));
    var b = [];
    for(var j=0;j<total;j+=step){
      b.push([Math.round(s.body[j].x), Math.round(s.body[j].y)]);
    }
    if(!isViewer && (total - 1) % step !== 0){
      var lastP = s.body[total-1];
      b.push([Math.round(lastP.x), Math.round(lastP.y)]);
    }
    snakes.push({
      id: s.id, n: s.name, h: s.hue, l: Math.floor(s.len),
      r: Math.round(s.r*10)/10,
      a: Math.round(s.angle*100)/100,
      b: b,
      bn: total,         // 原始节点数（不能叫 n，n 是名字）
      v: Math.round(s._spd || s.speed),   // 当前实际速度（px/s），客户端预测用
      st: step,          // 采样间隔
      bo: s.boost ? 1 : 0,
      bot: s.isBot ? 1 : 0,
      sc: Math.round(s.score),
      k: s.kills,
      sh: s.shieldUntil > w.time ? 1 : 0,
      sp: s.speedUntil > w.time ? 1 : 0,
      sz: s.shrinkUntil > w.time ? 1 : 0,
      sg: Math.max(0, Math.round((s.spawnGuard - w.time)*10)/10),
      rdy: s.ready ? 1 : 0,
      sk: s.skin
    });
  }

  var r = w.round;
  var left = 0;
  if(r.phase === 'running'){
    left = (r.endsAt === Infinity) ? -1 : Math.max(0, r.endsAt - w.time);
  }else{
    left = Math.max(0, r.t);
  }

  var msg = {
    t: Math.round(w.time*1000),
    s: snakes,
    r: {
      ph: r.phase,
      m: w.mode,
      left: Math.round(left*10)/10,
      arena: Math.round(w.arenaR),
      rdy: readyCount(w),
      need: BRAWL_NEED,
      comp: COMPETITIVE[w.mode] ? 1 : 0,
      mul: r.lenMul,
      shr: (w.mode === MODE_BRAWL && r.phase === 'running')
             ? Math.max(0, Math.round((r.nextShrink - w.time)*10)/10) : -1,
      res: r.result
    }
  };

  if(w.zones && w.zones.length){
    var zs = new Array(w.zones.length);
    for(var zq=0; zq<w.zones.length; zq++){
      var zn = w.zones[zq];
      zs[zq] = [Math.round(zn.x), Math.round(zn.y), Math.round(zn.r), zn.type];
    }
    msg.z = zs;
  }

  if(w.powerups.length){
    var pus = new Array(w.powerups.length);
    for(var q=0;q<w.powerups.length;q++){
      var p = w.powerups[q];
      pus[q] = [Math.round(p.x), Math.round(p.y), p.type];
    }
    msg.p = pus;
  }

  if(w.events.length) msg.ev = w.events;
  w.events = [];

  if(includeOrbs){
    var orbs = [];
    var cx = arguments[2], cy = arguments[3];
    var lim = 2400 * 2400;
    for(var k=0;k<w.orbs.length;k++){
      var o = w.orbs[k];
      if(cx !== undefined && cx !== null && cy !== undefined && cy !== null){
        var ddx = o.x - cx, ddy = o.y - cy;
        if(ddx*ddx + ddy*ddy > lim) continue;     // 视野外的不发
      }
      orbs.push([Math.round(o.x), Math.round(o.y)]);   // 只发坐标，颜色/大小由客户端推导
    }
    msg.o = orbs;
  }
  return msg;
}

function makeZones(w){
  w.zones = [];
  var defs = [
    { type:0, ox:-430, oy:-360, r:300, rad:120, sp:0.11, ph:0.0 },  // 涌流
    { type:1, ox: 520, oy:-260, r:340, rad:150, sp:0.08, ph:2.1 },  // 迷雾
    { type:0, ox:  60, oy: 520, r:320, rad:170, sp:0.09, ph:4.0 }
  ];
  for(var i=0;i<defs.length;i++){
    var d = defs[i];
    w.zones.push({
      type:d.type, ox:d.ox, oy:d.oy, r:d.r, rad:d.rad, sp:d.sp, ph:d.ph,
      x:d.ox, y:d.oy
    });
  }
}

function zoneSpeed(w, s){
  if(!w.zones) return 1;
  for(var i=0;i<w.zones.length;i++){
    var z = w.zones[i];
    if(z.type !== 0) continue;
    var dx = s.x - z.x, dy = s.y - z.y;
    if(dx*dx + dy*dy < z.r*z.r) return 1.35;
  }
  return 1;
}

function createWorld(opts){
  opts = opts || {};
  var mode = opts.mode || MODE_NORMAL;
  var w = {
    mode: mode,
    arenaR: ARENA_R,
    snakes: [], orbs: [], powerups: [], events: [],
    time: 0, orbTimer: 0, puTimer: 0, puSeq: 0,
    deathOrder: [], emptySince: 0,
    round: {
      phase: 'idle', t: 0, endsAt: 0, result: null,
      nextShrink: 0, shrinkStep: 0, lenMul: 1, startedAt: 0
    }
  };

  var i;
  if(mode === MODE_BRAWL || mode === MODE_SURV){
    w.round.phase = 'lobby';
    var lobbyOrbs = (mode === MODE_SURV) ? SURV_ORB_TARGET : ORB_TARGET;
    for(i=0;i<lobbyOrbs;i++) spawnRandomOrb(w);
    return w;
  }

  w.round.phase = (mode === MODE_NORMAL || mode === MODE_CASUAL || mode === MODE_LAB) ? 'running' : 'idle';
  if(mode === MODE_NORMAL || mode === MODE_CASUAL || mode === MODE_LAB) w.round.endsAt = Infinity;
  for(i=0;i<BOT_COUNT;i++) addBot(w);
  if(mode !== MODE_SURV){
    for(i=0;i<ORB_TARGET;i++) spawnRandomOrb(w);
  }
  if(mode === MODE_LAB) makeZones(w);
  return w;
}

return {
  ARENA_R: ARENA_R,
  ARENA_MIN: ARENA_MIN,
  BOT_COUNT: BOT_COUNT,
  ORB_TARGET: ORB_TARGET,
  ROUND_TIME: ROUND_TIME,
  FIXED_LEN: FIXED_LEN,
  BRAWL_BASE_LEN: BRAWL_BASE_LEN,
  BRAWL_NEED: BRAWL_NEED,
  COMPETITIVE: COMPETITIVE,
  resetMatch: resetMatch,
  MODE_NORMAL: MODE_NORMAL,
  MODE_BRAWL: MODE_BRAWL,
  MODE_SURV: MODE_SURV,
  advanceHead: advanceHead,
  pushPathPoint: pushPathPoint,
  pathFromBody: pathFromBody,
  rebuildBody: rebuildBody,
  radiusFor: radiusFor,
  refreshStats: refreshStats,
  MODE_CASUAL: MODE_CASUAL,
  MODE_LAB: MODE_LAB,
  createWorld: createWorld,
  update: update,
  serialize: serialize,
  join: join,
  addBot: addBot,
  findSnake: findSnake,
  removeSnake: removeSnake,
  setInput: setInput,
  setReady: setReady,
  setLenMul: setLenMul
};
})();

if(typeof module !== 'undefined' && module.exports) module.exports = Game;
