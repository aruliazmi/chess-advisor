#!/usr/bin/env python3
"""Build extension/content.js from userscript.user.js.

The overlay logic lives in the userscript. For the extension build we swap the
transport for chrome.runtime messaging, persist settings in chrome.storage, and
add the zero-footprint window mode (no DOM on chess.com; the advisor renders in
its own extension window).
"""
US = "userscript.user.js"
OUT = "extension/content.js"


def build():
    src = open(US).read()
    body = src[src.index("(function () {"):]

    anchor = "  let status = 'starting';\n"
    assert anchor in body
    body = body.replace(anchor, anchor + r'''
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
''', 1)

    # Window mode never touches the page DOM.
    body = body.replace("  function ensurePanel() {\n", "  function ensurePanel() {\n    if (MODE === 'window') return;\n", 1)
    body = body.replace("  function drawArrows(moves, flipped) {\n", "  function drawArrows(moves, flipped) {\n    if (MODE === 'window') return;\n", 1)

    # Toggle persists.
    old_toggle = """  function toggle() {
    enabled = !enabled;
    if (panel) panel.classList.toggle('np-off', !enabled);
    if (!enabled) clearArrows();
    const dot = panel && panel.querySelector('#np-dot');
    if (dot) dot.classList.toggle('off', !enabled);
  }
"""
    assert old_toggle in body
    body = body.replace(old_toggle, """  function toggle() {
    enabled = !enabled;
    try { chrome.storage.local.set({ enabled }); } catch (e) { /* ignore */ }
    applyEnabled();
  }
""", 1)

    # Transport: background service worker.
    start = body.index("    if (typeof GM_xmlhttpRequest === 'function') {")
    end = body.index("  // ---------- main loop ----------")
    body = body[:start] + """    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'ca_eval', payload: { fen, multipv: MULTIPV, movetime: MOVETIME } }, reply => {
        if (chrome.runtime.lastError) { fail('extension error'); return; }
        finish(reply);
      });
    } else {
      fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
        .then(r => r.text()).then(finish).catch(() => fail('network error'));
    }
  }

""" + body[end:]

    # Keep the latest board for the state push.
    old_read = "    const dom = readBoard();\n    if (!dom) { liveFen = ''; clearArrows(); setStatus('no board on this page'); return; }\n"
    assert old_read in body
    body = body.replace(old_read, "    const dom = readBoard();\n    lastDom = dom;\n    if (!dom) { liveFen = ''; clearArrows(); setStatus('no board on this page'); return; }\n", 1)

    old_interval = "  setInterval(() => { try { tick(); } catch (e) { /* keep the loop alive */ } }, 600);\n"
    assert old_interval in body
    body = body.replace(old_interval, old_interval + "  setInterval(() => { try { pushState(lastDom); } catch (e) { /* ignore */ } }, 800);\n", 1)

    out = "// Generated from userscript.user.js by build_content.py — do not edit directly.\n" + body
    open(OUT, "w").write(out)
    print("wrote", OUT, len(out), "bytes")


if __name__ == "__main__":
    build()
