// Advisor window: renders the board, arrows and picks from the state pushed by the content script.
const COLORS = ['#22c55e', '#38bdf8', '#f59e0b'];
const GLYPH_W = { p: '♙', n: '♘', b: '♗', r: '♖', q: '♕', k: '♔' };
const GLYPH_B = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };

function sqCenter(sq, flipped) {
  const file = sq.charCodeAt(0) - 96;
  const rank = parseInt(sq[1], 10);
  if (!flipped) return [(file - 1) * 100 + 50, (8 - rank) * 100 + 50];
  return [(8 - file) * 100 + 50, (rank - 1) * 100 + 50];
}

function geoPath(from, to, flipped, isKnight) {
  const [x0, y0] = sqCenter(from, flipped);
  const [x2, y2] = sqCenter(to, flipped);
  if (!isKnight) {
    const dx = x2 - x0, dy = y2 - y0, len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    return { d: `M ${x0 + ux * 26} ${y0 + uy * 26} L ${x2 - ux * 30} ${y2 - uy * 30}`, mid: [(x0 + x2) / 2, (y0 + y2) / 2] };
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

function arrowSvg(mv, index, flipped) {
  const color = COLORS[index];
  const geo = geoPath(mv.uci.slice(0, 2), mv.uci.slice(2, 4), flipped, /^n/i.test(mv.san || ''));
  const [mx, my] = geo.mid;
  return `<path d="${geo.d}" fill="none" stroke="${color}" stroke-width="${index === 0 ? 17 : 13}" stroke-linecap="round" stroke-linejoin="round" opacity="${index === 0 ? 0.9 : 0.72}" marker-end="url(#ah${index})"/>
    <g><rect x="${mx - 31}" y="${my - 17}" width="62" height="34" rx="10" fill="rgba(9,14,25,.92)" stroke="${color}" stroke-width="2.5"/>
    <text x="${mx}" y="${my + 9}" text-anchor="middle" fill="${color}" font-size="24" font-weight="700" font-family="Arial,sans-serif">${Math.round(mv.win)}%</text></g>`;
}

function renderBoard(state) {
  const svg = document.getElementById('board');
  const flipped = !!state.flipped;
  let html = `<defs>${COLORS.map((c, i) =>
    `<marker id="ah${i}" viewBox="0 0 10 10" refX="6.4" refY="5" markerWidth="4.6" markerHeight="4.6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`).join('')}</defs>`;
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      html += `<rect x="${col * 100}" y="${row * 100}" width="100" height="100" fill="${(row + col) % 2 === 0 ? '#eeeed2' : '#769656'}"/>`;
    }
  }
  if (state.board) {
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const file = flipped ? 8 - col : col + 1;
        const rank = flipped ? row + 1 : 8 - row;
        const ch = (state.board[8 - rank] || '')[file - 1];
        if (!ch || ch === '.') continue;
        const isWhite = ch === ch.toUpperCase();
        const glyph = (isWhite ? GLYPH_W : GLYPH_B)[ch.toLowerCase()] || '';
        const x = col * 100 + 50, y = row * 100 + 78;
        html += `<text x="${x}" y="${y}" font-size="82" text-anchor="middle" font-family="'Segoe UI Symbol','Noto Sans Symbols 2',serif" fill="${isWhite ? '#f8fafc' : '#0b1220'}" stroke="${isWhite ? '#0b1220' : '#e5e7eb'}" stroke-width="2.5">${glyph}</text>`;
      }
    }
  }
  if (state.rec && state.rec.moves && state.myTurn && !state.over) {
    state.rec.moves.slice(0, 3).forEach((mv, i) => { html += arrowSvg(mv, i, flipped); });
  }
  svg.innerHTML = html;
}

function rowHtml(mv, index, isPick) {
  const value = mv.mate != null ? `M${Math.abs(mv.mate)}` : (mv.cp != null ? `${mv.cp >= 0 ? '+' : ''}${(mv.cp / 100).toFixed(2)}` : '');
  return `<div class="row${isPick ? ' pick' : ''}"><span class="rank">${isPick ? '★' : index + 1}</span>` +
    `<span class="san">${mv.san || mv.uci}</span><span class="pct">${Math.round(mv.win)}%</span><span class="ev">${value}</span></div>`;
}

function render(state) {
  const statusEl = document.getElementById('status');
  const listEl = document.getElementById('list');
  const riskEl = document.getElementById('risk');
  if (!state) { statusEl.textContent = 'waiting for the chess.com page…'; return; }
  renderBoard(state);
  if (state.over) {
    statusEl.textContent = 'game over';
    listEl.innerHTML = '';
    riskEl.textContent = '';
    return;
  }
  if (!state.myTurn) {
    statusEl.textContent = 'waiting for opponent…';
    listEl.innerHTML = '';
  } else if (state.rec && state.rec.moves && state.rec.moves.length) {
    statusEl.textContent = state.status || '';
    listEl.innerHTML = state.rec.moves.map((mv, i) => rowHtml(mv, i, state.rec.pickUci === mv.uci)).join('');
  } else {
    statusEl.textContent = 'calculating…';
    listEl.innerHTML = '';
  }
  if (state.risk && state.risk.n) {
    riskEl.classList.toggle('warn', !!state.risk.warn);
    riskEl.textContent = `acc ${state.risk.acc}% (aim ${state.risk.targetAcc}%) · match ${state.risk.match}% · streak ${state.risk.streak}`;
  } else {
    riskEl.textContent = '';
  }
}

chrome.runtime.onMessage.addListener(msg => {
  if (msg && msg.type === 'ca_state_broadcast') render(msg.state);
});
chrome.runtime.sendMessage({ type: 'ca_get_state' }, state => {
  if (!chrome.runtime.lastError) render(state);
});
