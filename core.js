/* 魚市場直播・語音報價字幕 — 共用核心（電腦版 index.html 與手機版 phone.html 共用）
 * 內容：設定儲存、中文數字、報價解析、語音指令、看板 HTML、直播畫面樣式、語音辨識 */
window.FishCore = (() => {
'use strict';

const CFG = window.FISH_CONFIG || {};
const KEY = CFG.key || 'fishlive.v1';
const DEF = Object.assign({
  lang: 'zh-TW',
  title: '今日現流報價',
  notice: '',
  bg: '#00ff00',
  pc: '#ffd400',
  fs: 5.2,
  padTop: 3.5,          // 看板上方留白（畫面高度 %）
  subPos: 'bottom',     // bottom = 字幕在最下面；below = 字幕緊接在看板下方
  layout: 'both',
  max: 6,
  subSecs: 6,
  newestTop: true,
  commands: true,
  known: '蝦子 白蝦 草蝦 泰國蝦 天使紅蝦 紅蝦 甜蝦 明蝦 龍蝦 蝦仁 石斑 龍虎斑 青斑 老虎斑 鱸魚 金目鱸 七星鱸 鮭魚 鮭魚頭 鯛魚 鯛魚片 黑鯛 紅魽 紅甘 紅條 白鯧 黑鯧 鯧魚 午仔魚 白帶魚 虱目魚 虱目魚肚 吳郭魚 秋刀魚 鯖魚 土魠 鮪魚 旗魚 鬼頭刀 赤鯮 馬頭魚 石狗公 透抽 小卷 花枝 章魚 魷魚 軟絲 螃蟹 花蟹 紅蟳 沙公 沙母 帝王蟹 松葉蟹 三點蟹 蟹腳 蛤蜊 文蛤 牡蠣 蚵仔 干貝 扇貝 九孔 鮑魚 海膽 海瓜子 淡菜 鰻魚 魚卵 烏魚子',
  corr: '瞎子=>蝦子\n石班=>石斑\n時班=>石斑\n十斑=>石斑\n一金=>一斤\n一今=>一斤\n一筋=>一斤\n一相=>一箱\n一想=>一箱'
}, CFG.defaults || {});

/* ---------------- 儲存 ---------------- */
const store = (() => {
  try{
    const o = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { settings: Object.assign({}, DEF, o.settings || {}), items: Array.isArray(o.items) ? o.items : [] };
  }catch(e){ return { settings: Object.assign({}, DEF), items: [] }; }
})();
const S = store.settings;
function save(){ try{ localStorage.setItem(KEY, JSON.stringify(store)); }catch(e){} }
function resetSettings(){ for(const k of Object.keys(S)) delete S[k]; Object.assign(S, DEF); save(); }

const undoStack = [];
function snapshot(){ undoStack.push(JSON.stringify(store.items)); if(undoStack.length > 30) undoStack.shift(); }
function undo(){ if(!undoStack.length) return false; store.items = JSON.parse(undoStack.pop()); save(); return true; }
function clearItems(){ snapshot(); store.items = []; save(); }

/* ---------------- 中文數字 ---------------- */
const CN_DIGIT = {'零':0,'〇':0,'一':1,'二':2,'兩':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
const CN_UNIT = {'十':10,'百':100,'千':1000};
function cnToNum(str){
  if(str == null) return NaN;
  str = String(str).replace(/[,，\s]/g, '');
  if(!str) return NaN;
  if(/^\d+(\.\d+)?$/.test(str)) return parseFloat(str);
  const toks = str.match(/\d+(?:\.\d+)?|./g) || [];
  const hasUnit = toks.some(t => t in CN_UNIT || t === '萬' || t === '万');
  if(!hasUnit){                       // 例如「五八零」
    let s = '';
    for(const t of toks){
      if(/^\d/.test(t)) s += t;
      else if(t in CN_DIGIT) s += CN_DIGIT[t];
      else if(t === '點' || t === '.') s += '.';
      else return NaN;
    }
    return s ? parseFloat(s) : NaN;
  }
  let total = 0, section = 0, num = 0, numSet = false, lastUnit = 0;
  for(const t of toks){
    if(/^\d/.test(t)){ num = parseFloat(t); numSet = true; }
    else if(t in CN_DIGIT){
      num = CN_DIGIT[t]; numSet = num !== 0;
      if(num === 0) lastUnit = 0;     // 「一千零五」不套用省略規則
    }
    else if(t in CN_UNIT){
      const u = CN_UNIT[t];
      section += (numSet ? num : 1) * u;
      num = 0; numSet = false; lastUnit = u;
    }
    else if(t === '萬' || t === '万'){
      if(numSet) section += num;
      total += (section || 1) * 10000;
      section = 0; num = 0; numSet = false; lastUnit = 10000;
    }
    else return NaN;
  }
  if(numSet) section += lastUnit >= 10 ? num * lastUnit / 10 : num;   // 「五百八」= 580
  return total + section;
}

/* ---------------- 報價解析 ---------------- */
const UNITS = ['公斤','台斤','斤','箱','尾','隻','只','條','盒','包','份','盤','顆','粒','袋','籃','件','組','片','塊','罐','桶','串','打','kg','KG','Kg'];
const UNIT_ALT = UNITS.join('|');
const UNIT_LA = UNITS.filter(u => u !== '塊').join('|');
const CN_NUM_CH = '零〇一二兩两三四五六七八九十百千萬万';
const NAME = '([\\u4e00-\\u9fffA-Za-z]+?)';
const QTY = '([0-9一二兩两三四五六七八九十半每]*)';
const CONN = '(?:只要|特價|算你|大概|賣|算|是|就|才|要|=|:|：|，|,|\\s)*';
const SUFFIX = '(?:塊錢|塊|元)?';
// 品名 + 數量 + 單位 + 價格：「蝦子一斤580」「石斑一箱一千」
const RE_A = new RegExp(NAME + '\\s*' + QTY + '\\s*(' + UNIT_ALT + ')' + CONN + '\\$?\\s*([0-9.' + CN_NUM_CH + ']+)(?![0-9.]|\\s*(?:' + UNIT_LA + '))\\s*' + SUFFIX, 'g');
// 品名 + 價格 + 一/每 + 單位：「石斑1000一箱」
const RE_B = new RegExp(NAME + '\\s*\\$?\\s*([0-9]+(?:\\.[0-9]+)?|[' + CN_NUM_CH + ']+?)\\s*' + SUFFIX + '\\s*(?:一|每|1)\\s*(' + UNIT_ALT + ')', 'g');

const FILLERS = ['接下來','再來是','再來','然後','還有','今天','現在','我們家','我們','這邊','那邊','這個','那個','這款','那款','大家','來喔','來','喔','啊','欸','耶','看看','看','好','是','有','要','賣','新鮮','現撈','特價','這','那'];
const CN_SMALL = ['','一','兩','三','四','五','六','七','八','九','十'];

function knownList(){ return String(S.known || '').split(/[,，、\s]+/).filter(Boolean); }

function resolveName(raw){
  let n = String(raw).replace(/[^\u4e00-\u9fffA-Za-z]/g, '');
  if(!n) return '';
  const known = [...new Set([...store.items.map(i => i.name), ...knownList()])];
  const pick = s => {                 // 找出現在最後面（同位置取最長）的已知品項
    let best = '', bestEnd = -1;
    for(const k of known){
      if(!k) continue;
      const idx = s.lastIndexOf(k); if(idx < 0) continue;
      const end = idx + k.length;
      if(end > bestEnd || (end === bestEnd && k.length > best.length)){ best = k; bestEnd = end; }
    }
    return bestEnd === s.length ? best : '';
  };
  let hit = pick(n); if(hit) return hit;
  if(n.includes('的')){ const p = n.split('的').filter(Boolean); if(p.length) n = p[p.length - 1]; }
  let changed = true;
  while(changed && n){
    changed = false;
    for(const f of FILLERS){ if(n.startsWith(f) && n.length > f.length){ n = n.slice(f.length); changed = true; break; } }
  }
  n = n.replace(/(喔|啊|呢|啦|呀|耶)+$/, '');
  hit = pick(n); if(hit) return hit;
  if(n.length > 6) n = n.slice(-4);
  return n;
}

function qtyLabel(q){
  q = (q || '').replace('每', '');
  if(!q) return '一';
  if(q === '半') return '半';
  const n = cnToNum(q);
  if(!isFinite(n)) return q;
  return (Number.isInteger(n) && n >= 1 && n <= 10) ? CN_SMALL[n] : String(n);
}
function normUnit(u){ return /^kg$/i.test(u) ? '公斤' : u; }

function makeQuote(rawName, qty, unit, rawPrice, minPrice){
  const price = cnToNum(rawPrice);
  if(!isFinite(price) || price < minPrice) return null;
  const name = resolveName(rawName);
  if(!name || /^[0-9一二兩两三四五六七八九十半每百千萬]+$/.test(name)) return null;
  return { name, unit: qtyLabel(qty) + normUnit(unit), price };
}

function parseQuotes(text){
  const out = [];
  const rest = text.replace(RE_A, (m, name, qty, unit, price) => {
    const q = makeQuote(name, qty, unit, price, 1);
    if(q){ out.push(q); return ' | '; }
    return m;
  });
  rest.replace(RE_B, (m, name, price, unit) => {
    const q = makeQuote(name, '', unit, price, 10);
    if(q) out.push(q);
    return m;
  });
  return out;
}

function corrections(){
  return String(S.corr || '').split('\n').map(l => l.split(/=>|→|->|=/)).filter(p => p.length >= 2 && p[0].trim())
    .map(p => [p[0].trim(), p.slice(1).join('').trim()]);
}
function normalize(t){
  t = String(t)
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/＄/g, '$')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .trim();
  for(const [a, b] of corrections()) t = t.split(a).join(b);
  return t;
}

/* ---------------- 看板操作 ---------------- */
const uid = () => Math.random().toString(36).slice(2, 9);
function findItem(s){
  let best = null;
  for(const it of store.items){ if(it.name && s.includes(it.name) && (!best || it.name.length > best.name.length)) best = it; }
  return best;
}
function upsert(q){
  const now = Date.now();
  let it = store.items.find(i => i.name === q.name);
  if(it){
    Object.assign(it, q, { sold: false, t: now });
    if(S.newestTop){ store.items = store.items.filter(i => i !== it); store.items.unshift(it); }
  }else{
    it = Object.assign({ id: uid(), sold: false, t: now }, q);
    S.newestTop ? store.items.unshift(it) : store.items.push(it);
  }
}
function runCommands(text){
  const done = [];
  if(/(清除|清空)(全部|所有|看板|價格|報價)|全部(清掉|清除|刪除|清空)/.test(text)){
    store.items = []; done.push('清空看板'); return done;
  }
  const around = (idx, len, before) => before ? text.slice(Math.max(0, idx - 12), idx) : text.slice(idx + len, idx + len + 12);
  let m = /(刪除|移除|下架|拿掉)/.exec(text);
  if(m){
    const it = findItem(around(m.index, m[0].length, false)) || findItem(around(m.index, m[0].length, true));
    if(it){ store.items = store.items.filter(x => x !== it); done.push('刪除 ' + it.name); }
  }
  m = /(賣完|售完|完售|賣光|缺貨|沒貨|沒了)/.exec(text);
  if(m){
    const it = findItem(around(m.index, m[0].length, true));
    if(it && !it.sold){ it.sold = true; done.push(it.name + ' 售完'); }
  }
  m = /(補貨|恢復販售|又有了|有貨了)/.exec(text);
  if(m){
    const it = findItem(around(m.index, m[0].length, true)) || findItem(around(m.index, m[0].length, false));
    if(it && it.sold){ it.sold = false; done.push(it.name + ' 恢復'); }
  }
  return done;
}

/** 處理一句話：套用錯字修正 → 語音指令 → 報價。回傳 {text, quotes, cmds, changed} */
function processText(raw){
  const text = normalize(raw);
  if(!text) return { text: '', quotes: [], cmds: [], changed: false };
  const before = JSON.stringify(store.items);
  const cmds = S.commands ? runCommands(text) : [];
  const quotes = parseQuotes(text);
  quotes.forEach(upsert);
  const changed = quotes.length > 0 || cmds.length > 0;
  if(changed){ undoStack.push(before); if(undoStack.length > 30) undoStack.shift(); save(); }
  return { text, quotes, cmds, changed };
}

/** 手動修改看板上的某一格 */
function editItem(id, field, value){
  const it = store.items.find(i => i.id === id); if(!it) return;
  snapshot();
  const v = String(value).trim();
  if(field === 'price'){ const n = cnToNum(v.replace(/[$元塊]/g, '')); it.price = isFinite(n) ? n : v; }
  else it[field] = v;
  save();
}
function itemAction(id, action){
  const it = store.items.find(i => i.id === id); if(!it) return;
  snapshot();
  if(action === 'del') store.items = store.items.filter(i => i !== it);
  if(action === 'sold') it.sold = !it.sold;
  if(action === 'up'){ store.items = store.items.filter(i => i !== it); store.items.unshift(it); it.t = Date.now(); }
  save();
}

/* ---------------- 畫面輸出 ---------------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isNumPrice = p => typeof p === 'number' || /^\d+(\.\d+)?$/.test(String(p));
const fmtPrice = p => isNumPrice(p) ? Number(p).toLocaleString('en-US') : String(p);
function highlight(t){ return esc(t).replace(/(\$?\d[\d,.]*\s*(?:元|塊錢|塊)?)/g, '<span class="num">$1</span>'); }

function boardHTML(){
  const now = Date.now();
  return store.items.slice(0, Math.max(1, +S.max || 6)).map(it =>
    `<div class="item${it.sold ? ' sold' : ''}${now - it.t < 1500 ? ' fresh' : ''}">` +
    `<div class="nm">${esc(it.name)}</div><div class="u">${esc(it.unit)}</div>` +
    `<div class="pr">${isNumPrice(it.price) ? '<small>$</small>' : ''}${esc(fmtPrice(it.price))}</div>` +
    (it.sold ? '<div class="stamp">售完</div>' : '') + '</div>').join('');
}

// 直播畫面（看板＋字幕）樣式：需要 #wrap > #title #notice #board #sub
const OVERLAY_CSS = `
html{font-size:calc(var(--k,5) * min(1vw, .5625vh))}
body{margin:0;height:100vh;height:100dvh;overflow:hidden;background:var(--bg,#00ff00);color:#fff;
  font-family:"Microsoft JhengHei","Noto Sans TC","PingFang TC",sans-serif}
#wrap{position:absolute;inset:0;padding:var(--pt,3.5vh) 4vw 4vh;display:flex;flex-direction:column;pointer-events:none}
#title{align-self:flex-start;background:var(--pc);color:#111;font-weight:900;font-size:1em;padding:.12em .6em;border-radius:.3em .3em 0 0;letter-spacing:.08em}
#title:empty,#notice:empty{display:none}
#notice{background:#c8102e;color:#fff;font-weight:800;padding:.18em .6em;font-size:.8em;border-radius:0 .3em .3em .3em;margin-bottom:.3em;align-self:flex-start}
#board{display:flex;flex-direction:column;gap:.28em}
.item{position:relative;display:flex;align-items:baseline;gap:.35em;background:rgba(10,14,20,.86);border-left:.22em solid var(--pc);border-radius:.3em;padding:.16em .55em}
.nm{font-weight:900;font-size:1.45em;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:58%}
.u{font-size:.85em;color:#cfd6df;font-weight:700;white-space:nowrap}
.pr{margin-left:auto;font-weight:900;font-size:1.75em;color:var(--pc);line-height:1.15;white-space:nowrap}
.pr small{font-size:.55em;margin-right:.06em}
.item.fresh{animation:pop 1.8s ease-out}
@keyframes pop{0%{transform:translateX(-4%) scale(1.06);box-shadow:0 0 0 .14em var(--pc),0 0 1em var(--pc)}60%{transform:none;box-shadow:0 0 0 .08em var(--pc)}100%{box-shadow:none}}
.item.sold .pr{color:#8a8f96;text-decoration:line-through}
.item.sold .nm{opacity:.6}
.stamp{position:absolute;right:32%;top:50%;transform:translateY(-50%) rotate(-8deg);border:.1em solid #ff3b3b;color:#ff3b3b;background:rgba(0,0,0,.55);font-weight:900;font-size:1em;padding:0 .3em;border-radius:.2em}
#sub{margin-top:auto;background:rgba(0,0,0,.82);border-radius:.35em;padding:.3em .6em;font-size:1.15em;font-weight:700;line-height:1.35;text-align:center;transition:opacity .4s;text-shadow:0 .06em .08em #000}
body.sub-below #sub{margin-top:.5em}
#sub.hide{opacity:0}
#sub .num{color:var(--pc)}
#sub .interim{opacity:.8}
body.l-board #sub{display:none}
body.l-sub #title,body.l-sub #notice,body.l-sub #board{display:none}
@media (prefers-reduced-motion:reduce){.item.fresh{animation:none}}
`;
const OVERLAY_BODY = '<div id="wrap"><div id="title"></div><div id="notice"></div><div id="board"></div><div id="sub" class="hide"></div></div>';

function applyOverlaySettings(d){
  const r = d.documentElement.style;
  r.setProperty('--bg', S.bg); r.setProperty('--pc', S.pc); r.setProperty('--k', S.fs);
  r.setProperty('--pt', (+S.padTop || 0) + 'vh');
  const b = d.body.classList;
  b.remove('l-both', 'l-board', 'l-sub'); b.add('l-' + S.layout);
  b.toggle('sub-below', S.subPos === 'below');
  d.getElementById('title').textContent = S.title;
  d.getElementById('notice').textContent = S.notice;
}

/* ---------------- 字幕狀態 ---------------- */
const sub = { html: '', visible: false };
let subTimer = null, onSubChange = () => {};
function setSub(text, interim, holdSecs){
  if(!text) return;
  sub.html = interim ? `<span class="interim">${highlight(text)}</span>` : highlight(text);
  sub.visible = true;
  clearTimeout(subTimer);
  const secs = holdSecs != null ? holdSecs : +S.subSecs;
  if(secs > 0) subTimer = setTimeout(() => { sub.visible = false; onSubChange(); }, secs * 1000);
  onSubChange();
}
function paintSub(d){ const el = d.getElementById('sub'); if(!el) return; el.innerHTML = sub.html; el.classList.toggle('hide', !sub.visible || !sub.html); }

/* ---------------- 語音辨識 ---------------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const IS_ANDROID = /Android/i.test(navigator.userAgent);
/** h: { onFinal(text), onInterim(text), onState(state) }；state: listening / restarting / stopped / denied / network / nomic / unsupported */
function createRecognizer(h){
  let rec = null, want = false, wakeLock = null, timer = null, startedAt = 0, lastFinal = '', lastFinalAt = 0;
  async function lock(){
    if(!want || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try{ wakeLock = await navigator.wakeLock.request('screen'); }catch(e){}
  }
  const hidden = () => document.visibilityState === 'hidden';
  // 切到別的 App（例如回 TikTok）時辨識會被系統暫停；回到這頁就自動重新開始
  document.addEventListener('visibilitychange', () => { if(!hidden()){ lock(); if(want && rec) go(); } });
  function build(){
    rec = new SR();
    rec.continuous = !IS_ANDROID;      // Android 的連續模式會重複結果，改成每句自動重開
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onstart = () => h.onState('listening');
    rec.onresult = e => {
      let interim = '';
      for(let i = e.resultIndex; i < e.results.length; i++){
        const r = e.results[i], t = r[0].transcript;
        if(r.isFinal){
          const now = Date.now();
          if(t.trim() && !(t === lastFinal && now - lastFinalAt < 2000)){ lastFinal = t; lastFinalAt = now; h.onFinal(t); }
        }else interim += t;
      }
      h.onInterim(interim);
    };
    rec.onerror = e => {
      if(hidden()) return;
      if(e.error === 'not-allowed' || e.error === 'service-not-allowed'){ want = false; h.onState('denied'); }
      else if(e.error === 'network') h.onState('network');
      else if(e.error === 'audio-capture') h.onState('nomic');
    };
    rec.onend = () => {
      if(!want){ h.onState('stopped'); return; }
      h.onState('restarting');
      if(hidden()) return;               // 回到前景時由 visibilitychange 重開
      clearTimeout(timer);
      timer = setTimeout(() => { if(want) go(); }, Date.now() - startedAt < 1000 ? 1000 : 120);
    };
  }
  function go(){ rec.lang = S.lang; startedAt = Date.now(); try{ rec.start(); }catch(_){} }
  return {
    supported: !!SR,
    get on(){ return want; },
    start(){
      if(!SR){ h.onState('unsupported'); return; }
      want = true;
      if(!rec) build();
      go(); lock();
    },
    stop(){
      want = false; clearTimeout(timer);
      if(rec) try{ rec.stop(); }catch(_){}
      if(wakeLock){ wakeLock.release().catch(() => {}); wakeLock = null; }
      h.onState('stopped');
    },
    restart(){ if(want && rec) try{ rec.stop(); }catch(_){} }   // 換語言時用，onend 會自動重開
  };
}

const STATE_TEXT = {
  listening: '收音中', restarting: '收音中', stopped: '已停止',
  denied: '麥克風權限被拒絕：請在瀏覽器網站設定把「麥克風」設成允許，然後重新整理。',
  network: '語音辨識需要網路（聲音會送到 Google／Apple 辨識），請檢查網路，會自動重試。',
  nomic: '找不到麥克風，請確認麥克風有接好。',
  unsupported: '這個瀏覽器不支援語音辨識，請改用 Chrome（Android／電腦）或 Safari（iPhone）。'
};

return {
  DEF, S, store, save, resetSettings, snapshot, undo, clearItems,
  cnToNum, parseQuotes, normalize, resolveName, processText, editItem, itemAction,
  esc, fmtPrice, isNumPrice, highlight, boardHTML,
  OVERLAY_CSS, OVERLAY_BODY, applyOverlaySettings,
  sub, setSub, paintSub, set onSubChange(fn){ onSubChange = fn; },
  createRecognizer, STATE_TEXT, SR_SUPPORTED: !!SR, IS_ANDROID
};
})();
