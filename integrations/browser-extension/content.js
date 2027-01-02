// Undef Browser Companion — Active Video DOM & Subtitle Extractor (GPL-3.0-only)
// Runs on Douyin, Bilibili, YouTube, NetEase, QQ Music.
// Finds the active visible playing <video> (essential for Douyin's multi-video vertical feed),
// extracts song metadata (《歌名》, #hashtags, @mentions, music bar, CC captions) and syncs at ~450ms.

(() => {
  if (window.__undefVideoLyricsMounted) return;
  window.__undefVideoLyricsMounted = true;

  const host = location.hostname.toLowerCase();
  const site = host.includes('douyin.com') ? 'douyin'
    : host.includes('bilibili.com') ? 'bilibili'
    : host.includes('youtube.com') ? 'youtube'
    : host.includes('music.163.com') ? 'netease'
    : host.includes('qq.com') ? 'qq'
    : 'web';

  const clean = s => String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();

  function visibleArea(rect) {
    const x = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
    const y = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
    const total = Math.max(1, rect.width * rect.height);
    return { area: x * y, ratio: (x * y) / total };
  }

  function findActiveVideo() {
    const videos = [...document.querySelectorAll('video')];
    let best = null;
    let bestScore = -1;
    for (const v of videos) {
      if (v.readyState < 1) continue;
      const rect = v.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 120) continue;
      const vis = visibleArea(rect);
      if (vis.area < 8000) continue;
      let score = vis.ratio * 300;
      if (!v.paused && !v.ended) score += 1000;
      if (!v.muted && v.volume > 0) score += 400;
      if (v.currentTime > 0) score += 120;
      if (v.duration > 3) score += 80;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  function findDouyinCard(video) {
    if (!video) return document.body;
    let el = video;
    for (let i = 0; i < 16 && el && el !== document.body; i++) {
      const e2e = el.getAttribute?.('data-e2e') || '';
      const cls = typeof el.className === 'string' ? el.className : '';
      if (
        e2e === 'feed-active-video' ||
        e2e === 'detail-video-container' ||
        cls.includes('swiper-slide-active') ||
        el.querySelector?.('[data-e2e="video-desc"]')
      ) {
        return el;
      }
      el = el.parentElement;
    }
    return video.closest?.('[data-e2e*="video"], [class*="slide"], [class*="player"]') || document.body;
  }

  function extractVisibleText(root, selectors) {
    for (const sel of selectors) {
      const nodes = root.querySelectorAll?.(sel) || [];
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 8) continue;
        if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
        const t = clean(node.innerText || node.textContent);
        if (t) return t;
      }
    }
    return '';
  }

  function extractDouyinLowerLeftFallback(card) {
    // Geometric fallback matching Douyin's bottom-left video caption overlay (resilient to CSS hash changes)
    const parts = [];
    const seen = new Set();
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.childElementCount > 4) continue;
      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON') continue;
      const rect = node.getBoundingClientRect();
      if (rect.width < 30 || rect.height < 12 || rect.height > 220) continue;
      // Lower-left overlay above the bottom video player control bar
      if (rect.left > window.innerWidth * 0.55 || rect.right > window.innerWidth * 0.72) continue;
      if (rect.top < window.innerHeight * 0.48 || rect.bottom > window.innerHeight - 44) continue;
      const t = clean(node.innerText);
      if (!t || t.length < 2 || t.length > 260) continue;
      if (/^(?:共\d+人推荐|相关搜索|发一条友好|作者声明|合集|展开|收起|已关注|关注|点赞|评论|收藏|分享|\d{1,2}:\d{2})/.test(t)) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      parts.push(t);
    }
    // Keep distinct non-redundant lines (prefer strings with 《...》, #, or @)
    return parts.filter((p, idx) => !parts.some((other, j) => j !== idx && other.includes(p))).slice(0, 4).join(' ');
  }

  function extractNativeTextTrack(video) {
    if (!video?.textTracks) return '';
    try {
      for (const track of video.textTracks) {
        if (track.mode !== 'showing' || !track.activeCues?.length) continue;
        const texts = [];
        for (const cue of track.activeCues) {
          const t = clean(cue.text || '');
          if (t) texts.push(t);
        }
        if (texts.length) return texts.join(' ');
      }
    } catch {}
    return '';
  }

  function extractContext(video) {
    let title = clean(document.title);
    let desc = '';
    let musicTitle = '';
    let author = '';
    let captionText = extractNativeTextTrack(video);
    const hashtags = [];
    const mentions = [];

    if (site === 'douyin') {
      const card = findDouyinCard(video);
      desc = extractVisibleText(card, [
        '[data-e2e="video-desc"]',
        '[data-e2e="detail-video-info"]',
        '[class*="video-info-detail"]',
        '[class*="desc-text"]',
      ]);
      author = extractVisibleText(card, [
        '[data-e2e="feed-video-nickname"]',
        '[data-e2e="video-author-name"]',
        '[data-e2e="user-info-nickname"]',
        '[class*="account-name"]',
      ]);
      musicTitle = extractVisibleText(card, [
        '[data-e2e="video-music-info"]',
        '[data-e2e="music-title"]',
        '[class*="music-info"]',
        '[class*="video-music"]',
      ]);
      if (!desc) desc = extractDouyinLowerLeftFallback(card);
    } else if (site === 'bilibili') {
      title = extractVisibleText(document, ['h1.video-title', '.video-title', 'h1[title]']) || title;
      author = extractVisibleText(document, ['.up-name', '.username', '.up-detail-top a']);
      desc = extractVisibleText(document, ['.basic-desc-info', '.desc-info-text']).slice(0, 260);
      const ccNodes = [...document.querySelectorAll('.bpx-player-subtitle-panel-text, .bilibili-player-video-subtitle .subtitle-item-text')];
      const cc = ccNodes.map(n => clean(n.innerText)).filter(Boolean).join(' ');
      if (cc) captionText = cc;
    } else if (site === 'youtube') {
      title = extractVisibleText(document, [
        'h1.ytd-watch-metadata yt-formatted-string',
        'ytd-reel-video-renderer[is-active] h2',
        'h1.title',
      ]) || title;
      author = extractVisibleText(document, ['#owner #channel-name a', 'ytd-channel-name a']);
      const ccNodes = [...document.querySelectorAll('.ytp-caption-segment')];
      const cc = ccNodes.map(n => clean(n.innerText)).filter(Boolean).join(' ');
      if (cc) captionText = cc;
    } else if (navigator.mediaSession?.metadata) {
      const m = navigator.mediaSession.metadata;
      if (m.title) title = clean(m.title);
      if (m.artist) author = clean(m.artist);
    }

    const joined = `${title} ${desc} ${musicTitle}`;
    for (const m of joined.matchAll(/#([^\s#@《》【】，。！？,.!?]{2,24})/g)) {
      if (!hashtags.includes(m[1])) hashtags.push(m[1]);
    }
    for (const m of joined.matchAll(/@([^\s#@《》【】，。！？,.!?]{2,18})/g)) {
      if (!mentions.includes(m[1])) mentions.push(m[1]);
    }

    // Build stable per-video key so scrolling to next Douyin slide resets lyrics immediately
    let videoKey = `${site}|${location.pathname}${location.search}`;
    if (site === 'douyin') {
      const modalId = new URLSearchParams(location.search).get('modal_id') || '';
      const vidMatch = /\/video\/(\d+)/.exec(location.pathname);
      const id = modalId || vidMatch?.[1] || '';
      videoKey = `douyin|${id}|${desc.slice(0, 48)}|${author.slice(0, 20)}|${Math.round(video.duration || 0)}`;
    } else if (site === 'youtube') {
      const vid = new URLSearchParams(location.search).get('v') || location.pathname;
      videoKey = `youtube|${vid}`;
    } else if (site === 'bilibili') {
      const p = new URLSearchParams(location.search).get('p') || '1';
      videoKey = `bilibili|${location.pathname}|p${p}`;
    }

    return {
      site,
      url: location.href,
      videoKey,
      title,
      desc,
      musicTitle,
      author,
      hashtags,
      mentions,
      captionText,
      currentTime: Number((video.currentTime || 0).toFixed(2)),
      duration: Number.isFinite(video.duration) ? Number(video.duration.toFixed(2)) : 0,
      playing: !video.paused && !video.ended,
      muted: Boolean(video.muted || video.volume === 0),
      playbackRate: Number(video.playbackRate || 1),
      ts: Date.now(),
    };
  }

  let wasPlaying = false;
  let lastSentKey = '';
  let lastSentAt = 0;

  function tick(force = false) {
    if (!chrome?.runtime?.id) return;
    const video = findActiveVideo();
    if (!video) {
      wasPlaying = false;
      return;
    }
    const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
    // Only send while actively playing, OR send one immediate transition frame when user pauses!
    if (!isPlaying && !wasPlaying && !force) return;
    wasPlaying = isPlaying;

    const now = Date.now();
    const payload = extractContext(video);
    const changed = payload.videoKey !== lastSentKey;
    if (!force && !changed && now - lastSentAt < 220) return;
    lastSentKey = payload.videoKey;
    lastSentAt = now;

    try {
      chrome.runtime.sendMessage({ type: 'VIDEO_CONTEXT', payload }, () => {
        void chrome.runtime.lastError;
      });
    } catch {}
  }

  // Immediate event hooks (capture phase catches dynamically inserted <video> elements in Douyin/Bilibili SPAs!)
  for (const ev of ['play', 'pause', 'seeked', 'loadedmetadata', 'ratechange']) {
    document.addEventListener(ev, e => {
      if (e.target && e.target.tagName === 'VIDEO') tick(true);
    }, true);
  }

  // SPA URL / Douyin vertical swipe detection (250ms for instant slide transition)
  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      tick(true);
    } else {
      tick(false);
    }
  }, 250);
})();
