// Popup: toggle, mode and rating live in chrome.storage.local; also opens the advisor window.
const box = document.getElementById('enabled');
const modeSel = document.getElementById('mode');
const ratingInp = document.getElementById('rating');
const modeHint = document.getElementById('modehint');
const openBtn = document.getElementById('openwin');
const dot = document.getElementById('dot');
const statusEl = document.getElementById('status');

const MODE_HINTS = {
  window: 'page stays clean, advisor in its own window',
  overlay: 'arrows drawn on the board',
};

function updateModeHint() {
  modeHint.textContent = MODE_HINTS[modeSel.value] || MODE_HINTS.overlay;
}

chrome.storage.local.get({ enabled: true, mode: 'overlay', rating: 700 }, v => {
  box.checked = v.enabled !== false;
  modeSel.value = v.mode === 'window' ? 'window' : 'overlay';
  ratingInp.value = Number(v.rating) || 700;
  updateModeHint();
});

box.addEventListener('change', () => chrome.storage.local.set({ enabled: box.checked }));

modeSel.addEventListener('change', () => {
  chrome.storage.local.set({ mode: modeSel.value });
  updateModeHint();
  if (modeSel.value === 'window') chrome.runtime.sendMessage({ type: 'ca_open_window' });
});

ratingInp.addEventListener('change', () => {
  const value = Math.max(300, Math.min(2500, parseInt(ratingInp.value, 10) || 700));
  ratingInp.value = value;
  chrome.storage.local.set({ rating: value });
});

openBtn.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'ca_open_window' }));

chrome.runtime.sendMessage({ type: 'ca_health' }, resp => {
  if (chrome.runtime.lastError) {
    dot.className = 'dot bad';
    statusEl.textContent = `extension error: ${chrome.runtime.lastError.message}`;
    return;
  }
  if (resp && resp.ok) {
    dot.className = 'dot';
    statusEl.textContent = `engine online · ${resp.ms} ms`;
  } else {
    dot.className = 'dot bad';
    statusEl.textContent = `engine offline — ${(resp && resp.error) || 'no response'}`;
  }
});
