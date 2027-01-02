// Undef Browser Companion — MV3 Service Worker (GPL-3.0-only)
// Relays active video DOM context to local Undef Hub (127.0.0.1:4318) without mixed-content issues.

const HUB_BASE = 'http://127.0.0.1:4318/api/media/video-lyrics';
let lastBadge = '';
let lastState = null;
let hubOfflineUntil = 0;
let owner = null;
let latestContext = 0;

function setBadge(text, color = '#FF6B9D') {
  const key = `${text}|${color}`;
  if (key === lastBadge) return;
  lastBadge = key;
  try {
    chrome.action.setBadgeText({ text });
    if (text) chrome.action.setBadgeBackgroundColor({ color });
  } catch {}
}

function updateBadgeFromState(state) {
  if (!state || !state.active) {
    setBadge('');
    return;
  }
  if (state.mode === 'lyrics') {
    setBadge(state.anchored ? '♪' : '…', state.anchored ? '#FF6B9D' : '#6C5CE7');
  } else if (state.mode === 'captions') {
    setBadge('CC', '#3B82F6');
  } else if (state.mode === 'listening') {
    setBadge('…', '#6C5CE7');
  } else {
    setBadge('');
  }
}

async function callHub(subpath = '', method = 'GET', body = null) {
  const request = subpath === '/context' ? ++latestContext : 0;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const init = { method, signal: ctrl.signal };
    if (body !== null) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const res = await fetch(HUB_BASE + subpath, init);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (request && request !== latestContext) return { ok: true, data };
    hubOfflineUntil = 0;
    if (subpath === '' || subpath === '/context' || subpath === '/select-song' || subpath === '/recognize') {
      lastState = data;
      updateBadgeFromState(data);
    }
    return { ok: true, data };
  } catch (err) {
    if (request && request === latestContext) {
      hubOfflineUntil = Date.now() + 3000;
      setBadge('');
    }
    return { ok: false, error: err?.message || '无法连接本地 Undef Hub (127.0.0.1:4318)' };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'VIDEO_CONTEXT') {
    // Back off briefly if Undef Hub is currently not running
    if (Date.now() < hubOfflineUntil) {
      sendResponse({ ok: false, backoff: true });
      return false;
    }
    const payload = msg.payload || {};
    const tab = sender.tab;
    const otherTab = owner && tab && owner.id !== tab.id;
    if ((payload.playing === false && (!owner || otherTab || payload.videoKey !== owner.key))
        || (otherTab && !tab.active && Date.now() - owner.at < 1500)) {
      sendResponse({ ok: true, ignored: true });
      return false;
    }
    owner = payload.playing === false ? null : { id: tab?.id, key: payload.videoKey, at: Date.now() };
    callHub('/context', 'POST', payload).then(sendResponse);
    return true;
  }

  if (msg.type === 'GET_STATUS') {
    callHub('', 'GET').then(res => sendResponse({ ...res, cached: lastState }));
    return true;
  }

  if (msg.type === 'SELECT_SONG') {
    callHub('/select-song', 'POST', msg.payload || {}).then(sendResponse);
    return true;
  }

  if (msg.type === 'NUDGE') {
    callHub('/config', 'POST', { nudgeSec: Number(msg.delta) || 0 }).then(sendResponse);
    return true;
  }

  if (msg.type === 'RECOGNIZE') {
    callHub('/recognize', 'POST', {}).then(sendResponse);
    return true;
  }

  return false;
});
