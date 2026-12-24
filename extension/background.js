// Background service worker: engine requests, latest board state, advisor window.
const API = 'https://fck.ai.id/chess-advisor/api/eval';
const HEALTH = 'https://fck.ai.id/chess-advisor/api/health';

let latestState = null;
let advisorWinId = null;

function createAdvisorWindow() {
  chrome.windows.create(
    { url: chrome.runtime.getURL('advisor.html'), type: 'popup', width: 410, height: 720 },
    win => { advisorWinId = win ? win.id : null }
  );
}

function openAdvisorWindow() {
  if (advisorWinId == null) { createAdvisorWindow(); return; }
  chrome.windows.update(advisorWinId, { focused: true }, () => {
    if (chrome.runtime.lastError) createAdvisorWindow();
  });
}

chrome.windows.onRemoved.addListener(id => {
  if (id === advisorWinId) advisorWinId = null;
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  if (msg.type === 'ca_eval') {
    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg.payload || {}),
    })
      .then(r => r.json())
      .then(sendResponse)
      .catch(e => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  if (msg.type === 'ca_health') {
    const started = Date.now();
    fetch(HEALTH)
      .then(r => r.json())
      .then(data => sendResponse({ ok: true, data, ms: Date.now() - started }))
      .catch(e => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  if (msg.type === 'ca_state') {
    latestState = msg.state;
    chrome.runtime.sendMessage({ type: 'ca_state_broadcast', state: msg.state }).catch(() => {});
    return false;
  }

  if (msg.type === 'ca_get_state') {
    sendResponse(latestState);
    return false;
  }

  if (msg.type === 'ca_open_window') {
    openAdvisorWindow();
    sendResponse({ ok: true });
    return false;
  }
});
