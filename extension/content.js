// Generated from userscript.user.js by build_content.py — do not edit directly.
(function () {
  'use strict';

  // Keep a single owner per page: the extension and this userscript can both be installed.
  if (document.documentElement.dataset.npOwner) return;
  document.documentElement.dataset.npOwner = '1';

  const API = 'https://fck.ai.id/chess-advisor/api/eval';
  const MULTIPV = 10;     // candidates requested; arrows use the top 3, the picker samples all 10
  const MOVETIME = 1200;  // engine time per call, ms
  const COLORS = ['#22c55e', '#38bdf8', '#f59e0b'];
  const NS = 'http://www.w3.org/2000/svg';

  let enabled = true;
  let rating = 700;              // picker target rating; the extension overrides it from storage
  let game = null;               // chess.js position
  let rec = null;                // last eval, for rec.fen
  let status = 'starting';

  // ---------- extension glue ----------
  let MODE = 'overlay'; // 'overlay' | 'window'
  let lastDom = null;
  let lastPushSig = '';
  let lastPushAt = 0;

  function teardownOverlay() {
    const node = document.getElementById('np-panel');
    if (node) node.remove();
    const arrows = document.getElementById('np-arrows');
    if (arrows) arrows.remove();
    for (const el of document.querySelectorAll('style')) {
      if ((el.textContent || '').includes('#np-panel')) el.remove();
    }
    panel = panelBody = panelTitle = panelRisk = null;
    overlay = null;
    svgEl = null;
    styleEl = null;
  }

  function applyEnabled() {
    if (panel) panel.classList.toggle('np-off', !enabled);
    const dot = panel && panel.querySelector('#np-dot');
    if (dot) dot.classList.toggle('off', !enabled);
    if (!enabled) clearArrows();
  }

  function applyMode() {
    if (MODE === 'window') teardownOverlay();
  }

  function pushState(dom) {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
    const color = dom ? myColor(dom) : null;
    const state = {
      ts: Date.now(),
      url: location.href,
      mode: MODE,
      board: dom ? dom.rows : null,
      flipped: dom ? dom.flipped : false,
      myColor: color,
      myTurn: !!(dom && !dom.over && color && game && game.turn() === color),
      over: dom ? dom.over : false,
      fen: game ? game.fen() : null,
      clocks: [...document.querySelectorAll('.clock-time-monospace')].map(e => e.innerText),
      status,
      rec: rec ? { depth: rec.depth, moves: rec.rows || rec.moves.slice(0, 4), pickUci: rec.pickUci, delay: rec.delay } : null,
      risk: riskInfo(),
      rating,
    };
    const signature = JSON.stringify([
      state.fen, state.myTurn, state.over, state.status,
      state.rec && state.rec.pickUci, state.rec && state.rec.delay,
      state.rec && state.rec.moves.map(m => `${m.uci}:${Math.round(m.win)}`),
      state.risk && state.risk.match, state.risk && state.risk.streak,
      state.mode,
    ]);
    if (signature === lastPushSig && Date.now() - lastPushAt < 4000) return;
    lastPushSig = signature;
    lastPushAt = Date.now();
    try { chrome.runtime.sendMessage({ type: 'ca_state', state }); } catch (e) { /* ignore */ }
  }

  try {
    chrome.storage.local.get({ enabled: true, mode: 'overlay', rating: 700 }, v => {
      enabled = v.enabled !== false;
      MODE = v.mode || 'overlay';
      rating = Number(v.rating) || 700;
      applyEnabled();
      applyMode();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.enabled) { enabled = changes.enabled.newValue !== false; applyEnabled(); }
      if (changes.mode) { MODE = changes.mode.newValue || 'overlay'; applyMode(); }
      if (changes.rating) { rating = Number(changes.rating.newValue) || 700; }
    });
  } catch (e) { /* not running as an extension */ }
  let lastUrl = '';
  let lastFenReq = '';
  let lastDrawKey = '';
  let syncBlockedUntil = 0;
  let styleEl = null;
  let overlay = null;
  let svgEl = null;
  let panel = null;
  let panelBody = null;
  let panelTitle = null;
  let panelRisk = null;
  let ticking = false;
  let mismatchTicks = 0;
  let liveFen = '';
  const stats = { picks: [], accs: [], streak: 0 };

  const PANEL_CSS = `
    #np-panel{position:fixed;top:72px;right:14px;z-index:2147483000;width:252px;font:13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
      background:rgba(17,24,39,.94);color:#e5e7eb;border:1px solid rgba(148,163,184,.25);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.45);overflow:hidden;transition:opacity .15s}
    #np-panel.np-off{opacity:.35}
    #np-head{display:flex;align-items:center;gap:8px;padding:9px 11px;background:rgba(34,197,94,.12);border-bottom:1px solid rgba(148,163,184,.18);font-weight:600;letter-spacing:.2px;cursor:pointer;user-select:none}
    #np-dot{width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 8px #22c55e}
    #np-dot.off{background:#64748b;box-shadow:none}
    #np-head small{margin-left:auto;font-weight:400;opacity:.6}
    #np-body{padding:8px 10px 10px}
    #np-status{font-size:11.5px;opacity:.68;margin-bottom:6px;min-height:15px}
    .np-row{display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:7px}
    .np-row:nth-child(1){background:rgba(34,197,94,.14)}
    .np-rank{width:14px;text-align:center;opacity:.55;font-size:11px}
    .np-san{font-weight:700;font-size:14px;min-width:62px}
    .np-pct{font-variant-numeric:tabular-nums;font-weight:700;min-width:42px;text-align:right}
    .np-eval{font-variant-numeric:tabular-nums;opacity:.7;font-size:11.5px;margin-left:auto}
    #np-risk{font-size:10.5px;opacity:.55;margin-top:6px;letter-spacing:.2px}
    #np-risk.warn{color:#f87171;opacity:.95}
    #np-legend{display:flex;gap:8px;font-size:11px;opacity:.6;margin-top:7px;border-top:1px solid rgba(148,163,184,.15);padding-top:6px}
    #np-legend i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:3px;vertical-align:-1px}
  `;

  function ensureStyle() {
    if (styleEl && styleEl.isConnected) return styleEl;
    const el = document.createElement('style');
    el.textContent = PANEL_CSS;
    (document.head || document.documentElement).appendChild(el);
    styleEl = el;
    return el;
  }
  ensureStyle();

  // ---------- board reading ----------
  function boardEl() {
    return document.querySelector('#board-single') || document.querySelector('wc-chess-board') || document.querySelector('chess-board');
  }

  function readBoard() {
    const board = boardEl();
    if (!board) return null;
    const rows = Array.from({ length: 8 }, () => Array(8).fill('.'));
    board.querySelectorAll('.piece').forEach(el => {
      const cls = (el.getAttribute('class') || '').split(/\s+/);
      const pc = cls.find(c => /^[wb][pnbrqk]$/.test(c));
      const sq = cls.find(c => c.startsWith('square-'));
      if (!pc || !sq) return;
      const file = parseInt(sq[7], 10), rank = parseInt(sq[8], 10);
      if (!file || !rank) return;
      rows[8 - rank][file - 1] = pc[0] === 'w' ? pc[1].toUpperCase() : pc[1].toLowerCase();
    });
    return {
      board,
      rows,
      placement: compress(rows.map(r => r.join('')).join('/')),
      flipped: board.classList.contains('flipped'),
      over: overNow(board),
    };
  }

  function compress(dotFen) {
    return dotFen.split('/').map(row => {
      let out = '', run = 0;
      for (const ch of row) {
        if (ch === '.') { run++; continue; }
        if (run) { out += run; run = 0; }
        out += ch;
      }
      if (run) out += run;
      return out;
    }).join('/');
  }

  // Signals: the board's game-over class or a result modal. No page-wide text scan (false positives).
  function overNow(board) {
    if (board.classList.contains('game-over')) return true;
    return !!document.querySelector('.game-over-modal, .game-over-modal-subtitle-text, [class*="game-over-modal"], [class*="result-modal"]');
  }

  // Position straight from the DOM, used when the tracked game cannot follow the board.
  function domFen(dom) {
    return `${dom.placement} ${turnFromMoves() || turnFromClock() || 'w'} - - 0 1`;
  }

  // Move-list length parity gives the exact side to move on live and bot games.
  function turnFromMoves() {
    const n = document.querySelectorAll('.main-line-ply').length;
    return n ? ((n % 2 === 0) ? 'w' : 'b') : null;
  }

  function turnFromClock() {
    const el = document.querySelector('.clock-component.clock-player-turn');
    if (!el) return null;
    return el.className.includes('clock-white') ? 'w' : 'b';
  }

  function isBotPage() {
    return location.pathname.indexOf('/play/computer') === 0;
  }

  function myColor(dom) {
    const clock = document.querySelector('.clock-component.clock-bottom');
    if (clock) return clock.className.includes('clock-white') ? 'w' : 'b';
    // Bot games have no clocks; the bottom side is ours unless the board is flipped.
    if (isBotPage() && dom) return dom.flipped ? 'b' : 'w';
    return null;
  }

  // ---------- position tracking ----------
  function dfsFind(target, depth, deadline) {
    if (performance.now() > deadline) return null;
    for (const mv of game.moves({ verbose: true })) {
      if (performance.now() > deadline) return null;
      game.move(mv);
      let found = null;
      if (depth === 1) {
        if (game.fen().split(' ')[0] === target) found = [mv.san];
      } else {
        const tail = dfsFind(target, depth - 1, deadline);
        if (tail) found = [mv.san].concat(tail);
      }
      game.undo();
      if (found) return found;
    }
    return null;
  }

  // Shortest path first: longer odd-length detours reach the same placement with the wrong side to move.
  function findPath(target, maxDepth) {
    const deadline = performance.now() + 60;
    for (let d = 1; d <= maxDepth; d++) {
      const path = dfsFind(target, d, deadline);
      if (path) return path;
      if (performance.now() > deadline) return null;
    }
    return null;
  }

  function resetFromDom(dom) {
    const turn = turnFromMoves() || turnFromClock() || 'w';
    const fen = `${dom.placement} ${turn} ${castlingGuess(dom)} - 0 1`;
    for (const candidate of [fen, `${dom.placement} ${turn} - - 0 1`]) {
      try {
        const fresh = new Chess();
        fresh.load(candidate);
        game = fresh;
        return true;
      } catch (e) { /* try the next form */ }
    }
    return false;
  }

  function castlingGuess(dom) {
    const back8 = dom.rows[0].join(''), back1 = dom.rows[7].join('');
    let rights = '';
    if (back8.includes('k') && back8[7] === 'r') rights += 'k';
    if (back8.includes('k') && back8[0] === 'r') rights += 'q';
    if (back1.includes('K') && back1[7] === 'R') rights += 'K';
    if (back1.includes('K') && back1[0] === 'R') rights += 'Q';
    return rights || '-';
  }

  function sync(dom) {
    const target = dom.placement;
    if (!game) {
      game = new Chess();
      if (game.fen().split(' ')[0] !== target && !resetFromDom(dom)) game = new Chess();
      return;
    }
    const parity = turnFromMoves();
    if (parity && game.turn() !== parity && game.fen().split(' ')[0] === target) {
      resetFromDom(dom);
      return;
    }
    if (game.fen().split(' ')[0] === target) return;
    if (Date.now() < syncBlockedUntil) return;
    const path = findPath(target, 3);
    if (path) {
      for (const san of path) { try { game.move(san); } catch (e) { /* skip */ } }
      syncBlockedUntil = 0;
    } else if (!resetFromDom(dom)) {
      syncBlockedUntil = Date.now() + 3000;
    }
  }

  // ---------- overlay ----------
  function ensureOverlay(board) {
    if (overlay && overlay.parentElement === board) return overlay;
    const wrap = document.createElement('div');
    wrap.id = 'np-arrows';
    wrap.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:60;';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 800 800');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.style.cssText = 'width:100%;height:100%;display:block;';
    svg.innerHTML = `<defs>${COLORS.map((c, i) =>
      `<marker id="np-head-${i}" viewBox="0 0 10 10" refX="6.4" refY="5" markerWidth="4.6" markerHeight="4.6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`).join('')}</defs>`;
    wrap.appendChild(svg);
    if (getComputedStyle(board).position === 'static') board.style.position = 'relative';
    board.appendChild(wrap);
    overlay = wrap;
    svgEl = svg;
    return wrap;
  }

  function sqCenter(sq, flipped) {
    const file = sq.charCodeAt(0) - 96;
    const rank = parseInt(sq[1], 10);
    if (!flipped) return [(file - 1) * 100 + 50, (8 - rank) * 100 + 50];
    return [(8 - file) * 100 + 50, (rank - 1) * 100 + 50];
  }

  function clearArrows() {
    if (!svgEl) return;
    svgEl.querySelectorAll('.np-arrow,.np-label').forEach(n => n.remove());
  }

  // Sliding pieces move in a straight ray; the knight gets an L path with a rounded elbow.
  function arrowGeometry(from, to, flipped, isKnight) {
    const [x0, y0] = sqCenter(from, flipped);
    const [x2, y2] = sqCenter(to, flipped);
    if (!isKnight) {
      const dx = x2 - x0, dy = y2 - y0;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      return {
        d: `M ${x0 + ux * 26} ${y0 + uy * 26} L ${x2 - ux * 30} ${y2 - uy * 30}`,
        mid: [(x0 + x2) / 2, (y0 + y2) / 2],
      };
    }
    const dx = x2 - x0, dy = y2 - y0;
    const horizontalFirst = Math.abs(dx) >= Math.abs(dy);
    const ex = horizontalFirst ? x2 : x0;
    const ey = horizontalFirst ? y0 : y2;
    const l1x = Math.sign(ex - x0), l1y = Math.sign(ey - y0);
    const l2x = Math.sign(x2 - ex), l2y = Math.sign(y2 - ey);
    const len1 = Math.abs(ex - x0) + Math.abs(ey - y0);
    const len2 = Math.abs(x2 - ex) + Math.abs(y2 - ey);
    const pad0 = 26, pad1 = 32;
    const r = Math.min(44, len1 * 0.4, len2 * 0.4);
    const sx = x0 + l1x * pad0, sy = y0 + l1y * pad0;
    const tx = x2 - l2x * pad1, ty = y2 - l2y * pad1;
    const c1x = ex - l1x * r, c1y = ey - l1y * r;
    const c2x = ex + l2x * r, c2y = ey + l2y * r;
    const d = `M ${sx} ${sy} L ${c1x} ${c1y} Q ${ex} ${ey} ${c2x} ${c2y} L ${tx} ${ty}`;
    const seg1 = Math.max(0, len1 - pad0 - r);
    const seg3 = Math.max(0, len2 - pad1 - r);
    const at = (seg1 + r * 1.6 + seg3) * 0.5;
    let mx, my;
    if (at <= seg1) {
      mx = sx + l1x * at; my = sy + l1y * at;
    } else if (at <= seg1 + r * 1.6 + seg3) {
      const t = at - seg1 - r * 1.6;
      mx = c2x + l2x * t; my = c2y + l2y * t;
    } else {
      mx = (c2x + tx) / 2; my = (c2y + ty) / 2;
    }
    return { d, mid: [mx, my] };
  }

  function drawArrows(moves, flipped) {
    if (MODE === 'window') return;
    const board = boardEl();
    if (!board) return;
    ensureOverlay(board);
    clearArrows();
    if (!enabled) return;
    moves.slice(0, 3).forEach((mv, i) => {
      const geo = arrowGeometry(mv.uci.slice(0, 2), mv.uci.slice(2, 4), flipped, /^n/i.test(mv.san || ''));
      const color = COLORS[i];
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('class', 'np-arrow');
      path.setAttribute('d', geo.d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', color);
      path.setAttribute('stroke-width', i === 0 ? 17 : 13);
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute('opacity', i === 0 ? 0.85 : 0.68);
      path.setAttribute('marker-end', `url(#np-head-${i})`);
      svgEl.appendChild(path);

      const [mx, my] = geo.mid;
      const label = document.createElementNS(NS, 'g');
      label.setAttribute('class', 'np-label');
      const box = document.createElementNS(NS, 'rect');
      box.setAttribute('x', mx - 31); box.setAttribute('y', my - 17);
      box.setAttribute('width', 62); box.setAttribute('height', 34);
      box.setAttribute('rx', 10);
      box.setAttribute('fill', 'rgba(9,14,25,.9)');
      box.setAttribute('stroke', color);
      box.setAttribute('stroke-width', '2.5');
      const text = document.createElementNS(NS, 'text');
      text.setAttribute('x', mx); text.setAttribute('y', my + 9);
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('fill', color);
      text.setAttribute('font-family', 'Arial, sans-serif');
      text.setAttribute('font-size', '24');
      text.setAttribute('font-weight', '700');
      text.textContent = `${Math.round(mv.win)}%`;
      label.appendChild(box);
      label.appendChild(text);
      svgEl.appendChild(label);
    });
  }

  // ---------- panel ----------
  function ensurePanel() {
    if (MODE === 'window') return;
    if (panel) return;
    ensureStyle();
    panel = document.createElement('div');
    panel.id = 'np-panel';
    panel.innerHTML = `<div id="np-head"><span id="np-dot"></span><span>Notes</span><small>v1.8 · Alt+A</small></div>
      <div id="np-body"><div id="np-status">starting…</div><div id="np-list"></div><div id="np-risk"></div>
      <div id="np-legend"><span><i style="background:${COLORS[0]}"></i>best</span><span><i style="background:${COLORS[1]}"></i>2nd</span><span><i style="background:${COLORS[2]}"></i>3rd</span></div></div>`;
    document.documentElement.appendChild(panel);
    panelBody = panel.querySelector('#np-list');
    panelTitle = panel.querySelector('#np-status');
    panelRisk = panel.querySelector('#np-risk');
    restorePanelPosition();
    bindPanelDrag();
  }

  function restorePanelPosition() {
    try {
      const saved = JSON.parse(localStorage.getItem('np_pos') || 'null');
      if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
        panel.style.left = `${saved.left}px`;
        panel.style.top = `${saved.top}px`;
        panel.style.right = 'auto';
      }
    } catch (e) { /* keep default corner */ }
  }

  function bindPanelDrag() {
    const head = panel.querySelector('#np-head');
    let moved = false;
    head.addEventListener('mousedown', ev => {
      if (ev.button !== 0) return;
      const box = panel.getBoundingClientRect();
      const offX = ev.clientX - box.left, offY = ev.clientY - box.top;
      moved = false;
      const onMove = e2 => {
        if (Math.abs(e2.clientX - ev.clientX) + Math.abs(e2.clientY - ev.clientY) > 3) moved = true;
        if (!moved) return;
        const left = Math.max(0, Math.min(window.innerWidth - 60, e2.clientX - offX));
        const top = Math.max(0, Math.min(window.innerHeight - 30, e2.clientY - offY));
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
        panel.style.right = 'auto';
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        if (!moved) return;
        try {
          localStorage.setItem('np_pos', JSON.stringify({ left: parseInt(panel.style.left, 10), top: parseInt(panel.style.top, 10) }));
        } catch (e) { /* ignore */ }
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      ev.preventDefault();
    });
    head.addEventListener('click', () => {
      if (moved) { moved = false; return; }
      toggle();
    });
  }

  function setStatus(text) {
    status = text;
    if (panelTitle) panelTitle.textContent = text;
  }

  function clearPanelList() {
    if (panelBody) panelBody.innerHTML = '';
  }

  function toggle() {
    enabled = !enabled;
    try { chrome.storage.local.set({ enabled }); } catch (e) { /* ignore */ }
    applyEnabled();
  }

  // ---------- picker ----------
  function fenHash(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function mulberry(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Rating -> expected chess.com-style accuracy (piecewise linear over typical values).
  const ACC_TABLE = [[300, 0.50], [400, 0.55], [600, 0.63], [800, 0.70], [1000, 0.76], [1200, 0.81], [1500, 0.86], [1800, 0.90], [2100, 0.93], [2400, 0.96], [2800, 0.98]];

  function targetAccuracy(r) {
    if (r <= ACC_TABLE[0][0]) return ACC_TABLE[0][1];
    for (let i = 1; i < ACC_TABLE.length; i++) {
      const [r0, a0] = ACC_TABLE[i - 1];
      const [r1, a1] = ACC_TABLE[i];
      if (r <= r1) return a0 + (a1 - a0) * (r - r0) / (r1 - r0);
    }
    return ACC_TABLE[ACC_TABLE.length - 1][1];
  }

  // Lichess-style accuracy for a move: 103.1668 * exp(-0.04354 * win% lost) - 3.1669
  function moveAccuracy(lossWin) {
    return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * lossWin) - 3.1669));
  }

  // Accuracy controller: keeps the running average inside aim ± 2 while never
  // trading a decent position for a stat point (win% floor on every pick).
  function chooseMove(moves, fen) {
    const list = (moves || []).slice(0, 10).map((m, i) => ({
      m, rank: i + 1, loss: Math.max(0, (moves[0].win || 50) - (m.win || 50)),
    }));
    if (!list.length) return null;
    list.forEach(x => { x.acc = moveAccuracy(x.loss); });

    const aim = targetAccuracy(rating) * 100;
    const bestWin = moves[0].win || 50;
    const n = stats.accs.length;
    const mean = n ? stats.accs.reduce((a, b) => a + b, 0) / n : aim;
    const rng = mulberry(fenHash(fen + '#pick'));

    let desired;
    if (mean > aim + 1.5) desired = Math.max(35, aim - 2.2 * (mean - aim));
    else if (mean < aim - 1.5) desired = 100;
    else desired = aim + (rng() - 0.5) * 6;
    desired = Math.max(30, Math.min(100, desired));

    // safety: a weaker move is only allowed while the position stays healthy;
    // when clearly winning, keep the accuracy high and the eval loss small (convert, don't coast)
    const winning = bestWin >= 68;
    const floor = winning ? 60 : (bestWin >= 55 ? 48 : 40);
    const maxLoss = winning ? 8 : (bestWin >= 55 ? 12 : 18);
    if (winning) desired = Math.max(desired, 92);
    const safe = list.filter(x => (x.m.win || 0) >= Math.max(floor, bestWin - maxLoss));
    const pool = safe.length ? safe : [list[0]];

    let choice = pool[0];
    let bestDist = Infinity;
    for (const c of pool) {
      const dist = Math.abs(c.acc - desired) + (c.rank > 1 ? 0.4 : 0);
      if (dist < bestDist) { bestDist = dist; choice = c; }
    }
    if (stats.streak >= 2 && choice.rank === 1 && pool.length > 1) {
      const alt = pool.filter(x => x.rank > 1).sort((a, b) => Math.abs(a.acc - desired) - Math.abs(b.acc - desired))[0];
      if (alt) choice = alt;
    }
    return choice;
  }

  function clockSeconds() {
    const own = document.querySelector('.clock-component.clock-bottom .clock-time-monospace');
    const el = own || [...document.querySelectorAll('.clock-time-monospace')].pop();
    if (!el) return null;
    const m = (el.innerText || '').match(/(\d+):(\d+)/);
    return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
  }

  function thinkDelay(moves, fen, fullmove, leftSec) {
    const rng = mulberry(fenHash(fen + '#delay'));
    const gap = moves.length > 1 ? Math.abs((moves[0].win || 50) - (moves[1].win || 50)) : 4;
    let sec;
    if (fullmove <= 8) sec = 1 + rng() * 3;
    else if (gap < 3) sec = 6 + rng() * 10;
    else if (gap < 8) sec = 4 + rng() * 7;
    else sec = 2 + rng() * 5;
    if (leftSec != null) sec = Math.min(sec, Math.max(1, leftSec / 25));
    return Math.max(1, Math.round(sec));
  }

  function riskInfo() {
    const n = stats.picks.length;
    const targetAcc = Math.round(targetAccuracy(rating) * 100);
    if (!n) return { match: 0, avgRank: 0, streak: 0, n: 0, acc: 0, targetAcc, warn: false };
    const top1 = stats.picks.filter(x => x === 1).length;
    const acc = Math.round(stats.accs.reduce((a, b) => a + b, 0) / stats.accs.length);
    return {
      match: Math.round((top1 / n) * 100),
      avgRank: +(stats.picks.reduce((a, b) => a + b, 0) / n).toFixed(1),
      streak: stats.streak,
      n,
      acc,
      targetAcc,
      warn: acc > targetAcc + 12 || stats.streak >= 3,
    };
  }

  function renderPanel() {
    if (panelRisk) {
      const risk = riskInfo();
      panelRisk.classList.toggle('warn', !!risk.warn);
      panelRisk.textContent = risk.n
        ? `acc ${risk.acc}% (aim ${risk.targetAcc}%) · match ${risk.match}% · streak ${risk.streak}`
        : '';
    }
    if (!panelBody) return;
    if (!rec || !rec.rows) { panelBody.innerHTML = ''; return; }
    panelBody.innerHTML = rec.rows.map(mv => {
      const value = mv.mate != null ? `M${Math.abs(mv.mate)}` : (mv.cp != null ? `${mv.cp >= 0 ? '+' : ''}${(mv.cp / 100).toFixed(2)}` : '');
      const rank = rec.pickUci === mv.uci ? '★' : rec.moves.indexOf(mv) + 1;
      return `<div class="np-row"><span class="np-rank">${rank}</span><span class="np-san">${mv.san || mv.uci}</span><span class="np-pct">${Math.round(mv.win)}%</span><span class="np-eval">${value}</span></div>`;
    }).join('');
  }

  // ---------- engine call ----------
  function requestEval(fen) {
    lastFenReq = fen;
    setStatus('thinking…');
    const left = clockSeconds();
    const movetime = left != null && left < 90 ? 400 : (left != null && left < 240 ? 700 : MOVETIME);
    const body = JSON.stringify({ fen, multipv: MULTIPV, movetime });
    const fail = message => { lastFenReq = ''; setStatus(message); };
    const finish = reply => {
      let data = reply;
      if (typeof reply === 'string') {
        try { data = JSON.parse(reply); } catch (e) { data = null; }
      }
      if (!data || !data.ok) { fail('engine error'); return; }
      if (liveFen !== fen) return;
      const turn = fen.split(' ')[1];
      data.moves.sort((a, b) => (b.win || 0) - (a.win || 0));
      const probe = new Chess();
      for (const mv of data.moves) {
        try {
          probe.load(fen);
          const played = probe.move({ from: mv.uci.slice(0, 2), to: mv.uci.slice(2, 4), promotion: mv.uci[4] || 'q' });
          mv.san = played ? played.san : mv.uci;
        } catch (e) { mv.san = mv.uci; }
        if (mv.cp != null && turn === 'b') mv.cp = -mv.cp;
      }
      const pick = chooseMove(data.moves, fen);
      if (pick) {
        stats.picks.push(pick.rank);
        stats.accs.push(pick.acc);
        stats.streak = pick.rank === 1 ? stats.streak + 1 : 0;
      }
      data.pickUci = pick ? pick.m.uci : null;
      data.pickRank = pick ? pick.rank : null;
      data.pickAcc = pick ? Math.round(pick.acc) : null;
      data.rows = data.moves.slice(0, 4);
      if (pick && !data.rows.includes(pick.m)) data.rows.push(pick.m);
      data.delay = thinkDelay(data.moves, fen, parseInt(fen.split(' ')[5] || '1', 10), clockSeconds());
      rec = data;
      setStatus(`your move · depth ${data.depth} · wait ~${data.delay}s · ${pick ? (pick.m.san || pick.m.uci) : '-'}`);
      renderPanel();
    };
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'ca_eval', payload: { fen, multipv: MULTIPV, movetime } }, reply => {
        if (chrome.runtime.lastError) { fail('extension error'); return; }
        finish(reply);
      });
    } else {
      fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
        .then(r => r.text()).then(finish).catch(() => fail('network error'));
    }
  }

  // ---------- main loop ----------
  function tick() {
    if (ticking) return;
    ticking = true;
    try {
      tickInner();
    } catch (err) {
      lastDrawKey = '';
      clearArrows();
      setStatus(`error: ${err && err.message ? err.message : err}`);
    } finally {
      ticking = false;
    }
  }

  function tickInner() {
    if (document.hidden) return;
    if (panel && !panel.isConnected) {
      panel = panelBody = panelTitle = panelRisk = null;
      lastDrawKey = '';
    }
    ensurePanel();
    const dom = readBoard();
    lastDom = dom;
    if (!dom) { liveFen = ''; clearArrows(); setStatus('no board on this page'); return; }
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      game = null;
      rec = null;
      lastFenReq = '';
      lastDrawKey = '';
      mismatchTicks = 0;
    }
    sync(dom);

    // Watchdog: if the tracked game stops following the board, force a rebuild after 3 ticks.
    const tracked = !!game && game.fen().split(' ')[0] === dom.placement;
    if (tracked) {
      mismatchTicks = 0;
    } else {
      mismatchTicks++;
      if (mismatchTicks >= 3) {
        syncBlockedUntil = 0;
        resetFromDom(dom);
        mismatchTicks = 0;
      }
    }

    if (dom.over || (tracked && game.game_over())) {
      liveFen = '';
      setStatus('game over');
      clearArrows();
      clearPanelList();
      return;
    }
    const color = myColor(dom);
    if (!color) { liveFen = ''; clearArrows(); clearPanelList(); setStatus('open a live game to see recommendations'); return; }
    if (!enabled) { clearArrows(); setStatus('paused'); return; }

    const fen = tracked ? game.fen() : domFen(dom);
    liveFen = fen;
    if (fen.split(' ')[1] !== color) {
      clearArrows();
      clearPanelList();
      setStatus('waiting for opponent…');
      return;
    }
    if (!rec || rec.fen !== fen) {
      if (lastFenReq !== fen) requestEval(fen);
      return;
    }
    if (rec.fen.split(' ')[0] !== dom.placement) { clearArrows(); clearPanelList(); return; }
    if (svgEl && !svgEl.isConnected) lastDrawKey = '';
    const key = `${fen}|${rec.pickUci || ''}|${dom.flipped}`;
    if (key === lastDrawKey && svgEl && svgEl.isConnected && svgEl.querySelector('.np-arrow')) return;
    lastDrawKey = key;
    drawArrows(rec.moves, dom.flipped);
    renderPanel();
  }

  document.addEventListener('keydown', e => {
    if (e.altKey && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); toggle(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    lastDrawKey = '';
    try { tick(); } catch (e) { /* ignore */ }
  });
  window.addEventListener('pageshow', () => {
    lastDrawKey = '';
    try { tick(); } catch (e) { /* ignore */ }
  });

  setInterval(() => { try { tick(); } catch (e) { /* keep the loop alive */ } }, 600);
  setInterval(() => { try { pushState(lastDom); } catch (e) { /* ignore */ } }, 800);
})();
