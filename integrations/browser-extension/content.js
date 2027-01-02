// Undef Browser Companion — Active Video DOM & Subtitle Extractor (GPL-3.0-only)
// Runs on Douyin, Bilibili, YouTube, NetEase, QQ Music.
// Finds the active visible playing <video> (essential for Douyin's multi-video vertical feed),
// extracts song metadata (《歌名》, #hashtags, @mentions, music bar, CC captions) and syncs at ~250ms.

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

  function inViewport(rect) {
    return rect.top >= -40 && rect.bottom <= window.innerHeight + 40
      && rect.bottom > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth && rect.right > 0;
  }

  function slideOnScreen(rect) {
    if (inViewport(rect)) return true;
    const vis = visibleArea(rect);
    // Accept tall portrait/cover videos spanning the viewport, while rejecting half-offscreen adjacent swiper slides
    return (rect.top <= 40 && rect.bottom >= window.innerHeight - 40 && vis.area >= 8000) || vis.ratio >= 0.78;
  }

  function findActiveVideo() {
    const videos = [...document.querySelectorAll('video')];
    let best = null;
    let bestScore = -1;
    let bgPlaying = null;
    for (const v of videos) {
      if (v.readyState < 1 && (v.paused || !v.src)) continue;
      const isPlaying = !v.paused && !v.ended;
      const audible = !v.muted && v.volume > 0;
      const rect = v.getBoundingClientRect();
      const vis = visibleArea(rect);
      const slide = site === 'douyin' && v.closest?.(slideSelector);
      const slideRect = slide ? slide.getBoundingClientRect() : null;
      const validSlideRect = slideRect && slideRect.width >= 100 && slideRect.height >= 100;
      const onScreen = rect.width >= 120 && rect.height >= 120 && vis.area >= 8000
        && (site !== 'douyin' || (slideOnScreen(rect) && (!validSlideRect || slideOnScreen(slideRect))));
      if (!onScreen) {
        // Keep syncing when user minimizes Edge or listens to a background tab with audio!
        if (document.hidden && isPlaying && audible && !bgPlaying) bgPlaying = v;
        continue;
      }
      let score = vis.ratio * 300;
      if (inViewport(rect)) score += 600;
      if (slideRect && inViewport(slideRect)) score += 500;
      if (slide?.classList?.contains('swiper-slide-active')) score += 800;
      if (isPlaying) score += 1000;
      if (audible) score += 400;
      if (v.currentTime > 0) score += 120;
      if (v.duration > 3) score += 80;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best || bgPlaying;
  }

  const slideSelector = '.swiper-slide, [data-e2e="feed-active-video"], [data-e2e="detail-video-container"]';

  function findDouyinCard(video) {
    for (let el = video.parentElement; el && el !== document.body; el = el.parentElement) {
      const boundary = el.matches?.(slideSelector) || el.classList?.contains('swiper-slide-active');
      const rect = el.getBoundingClientRect();
      const sized = rect.width >= 100 && rect.height >= 100;
      const usable = document.hidden || !sized || slideOnScreen(rect);
      if (usable) {
        if (boundary) return el;
        // Never climb into a shared wrapper or fall back to document.body.
        if (el.querySelectorAll('video').length > 1) break;
        if (el.querySelector('[data-e2e="video-desc"]')) return el;
      }
      if (boundary) break;
    }
    return video;
  }

  function belongsToCard(node, root) {
    const slide = node.closest?.(slideSelector);
    return !slide || slide === root || slide.contains(root);
  }

  function douyinKey(video) {
    let id = '';
    for (let el = video; el && el !== document.body; el = el.parentElement) {
      id = el.getAttribute('data-e2e-vid') || el.getAttribute('aweme_id')
        || el.getAttribute('data-aweme-id') || el.getAttribute('data-aweme_id');
      if (id || el.matches?.(slideSelector)) break;
    }
    id ||= new URLSearchParams(location.search).get('modal_id') || /\/video\/(\d+)/.exec(location.pathname)?.[1] || '';
    // Ignore rotating CDN signatures. Only send a short hash of the media
    // path, never the signed playback URL or an account-specific query.
    const src = (video.currentSrc || video.src || '').split(/[?#]/)[0].replace(/^https?:\/\/[^/]+/, '');
    let hash = 2166136261;
    for (let i = 0; i < src.length; i++) hash = Math.imul(hash ^ src.charCodeAt(i), 16777619);
    return `douyin|${id}|${src ? (hash >>> 0).toString(36) : ''}`;
  }

  function extractVisibleText(root, selectors) {
    for (const sel of selectors) {
      const nodes = root.querySelectorAll?.(sel) || [];
      for (const node of nodes) {
        if (!document.hidden) {
          const rect = node.getBoundingClientRect();
          if (rect.width < 10 || rect.height < 8) continue;
          if (site === 'douyin' && (!inViewport(rect) || !belongsToCard(node, root))) continue;
          if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
        } else if (site === 'douyin' && !belongsToCard(node, root)) {
          continue;
        }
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
      if (!inViewport(rect) || !belongsToCard(node, card)) continue;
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

  function extractChapterTitle(card) {
    if (site === 'youtube') {
      return extractVisibleText(document, ['.ytp-chapter-title-content']);
    }
    if (site === 'bilibili') {
      return extractVisibleText(document, ['.bpx-player-ctrl-viewpoint .bpx-player-ctrl-btn-text', '.bpx-player-ctrl-viewpoint']);
    }
    if (site === 'douyin') {
      // Douyin concert / long-video chapter control bar right next to timecode: "第1章：发如雪"
      const roots = [card, document.body].filter(Boolean);
      const seen = new Set();
      for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        let node;
        while ((node = walker.nextNode())) {
          if (seen.has(node) || node.childElementCount > 2) continue;
          seen.add(node);
          const rect = node.getBoundingClientRect();
          if (!document.hidden && (rect.width < 20 || rect.height < 10 || rect.height > 60 || rect.top < window.innerHeight * 0.7)) continue;
          const t = clean(node.innerText || node.textContent);
          if (t && t.length <= 48 && /^第\s*\d+\s*章\s*[:：]\s*\S+/.test(t)) return t;
        }
      }
    }
    return '';
  }

  function extractContext(video) {
    let title = clean(document.title);
    let videoKey = `${site}|${location.pathname}${location.search}`;
    let desc = '';
    let musicTitle = '';
    let author = '';
    let chapterTitle = '';
    let captionText = extractNativeTextTrack(video);
    const hashtags = [];
    const mentions = [];

    if (site === 'douyin') {
      const card = findDouyinCard(video);
      videoKey = douyinKey(video);
      chapterTitle = extractChapterTitle(card);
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
      if (!desc && card !== video) desc = extractDouyinLowerLeftFallback(card);
      if (videoKey === 'douyin||') videoKey += desc.slice(0, 48) + '|' + author.slice(0, 20);
      if (chapterTitle) videoKey += '|ch:' + chapterTitle;
      if (location.pathname === '/' || location.pathname.startsWith('/jingxuan')) title = '';
      // A recycled card may retain the previous overlay for several frames.
      if (lastPayload && lastPayload.videoKey !== videoKey) {
        const sameVideoNewChapter = lastPayload.videoKey.split('|ch:')[0] === videoKey.split('|ch:')[0];
        if (!sameVideoNewChapter) {
          previousOverlay = lastPayload;
          overlayUntil = Date.now() + 900;
        }
      }
      if (previousOverlay && Date.now() < overlayUntil) {
        if (desc === previousOverlay.desc) desc = '';
        if (musicTitle === previousOverlay.musicTitle) musicTitle = '';
      }
    } else if (site === 'bilibili') {
      chapterTitle = extractChapterTitle(document.body);
      title = extractVisibleText(document, ['h1.video-title', '.video-title', 'h1[title]']) || title;
      author = extractVisibleText(document, ['.up-name', '.username', '.up-detail-top a']);
      desc = extractVisibleText(document, ['.basic-desc-info', '.desc-info-text']).slice(0, 260);
      const ccNodes = [...document.querySelectorAll('.bpx-player-subtitle-panel-text, .bilibili-player-video-subtitle .subtitle-item-text')];
      const cc = ccNodes.map(n => clean(n.innerText)).filter(Boolean).join(' ');
      if (cc) captionText = cc;
    } else if (site === 'youtube') {
      chapterTitle = extractChapterTitle(document.body);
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

    if (site === 'youtube') {
      const vid = new URLSearchParams(location.search).get('v') || location.pathname;
      videoKey = `youtube|${vid}` + (chapterTitle ? `|ch:${chapterTitle}` : '');
    } else if (site === 'bilibili') {
      const p = new URLSearchParams(location.search).get('p') || '1';
      videoKey = `bilibili|${location.pathname}|p${p}` + (chapterTitle ? `|ch:${chapterTitle}` : '');
    }

    return {
      site,
      url: location.href,
      videoKey,
      title,
      desc,
      musicTitle,
      chapterTitle,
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

  let lastPayload = null;
  let previousOverlay = null;
  let overlayUntil = 0;
  let poll = null;

  function send(payload) {
    lastPayload = payload;
    try {
      chrome.runtime.sendMessage({ type: 'VIDEO_CONTEXT', payload }, () => {
        void chrome.runtime.lastError;
      });
    } catch {}
  }

  function tick() {
    if (!chrome?.runtime?.id) return;
    const video = findActiveVideo();
    if (!video) {
      // A play event can fire midway through a swipe before either slide fits.
      if ([...document.querySelectorAll('video')].some(v => !v.paused && !v.ended)) {
        if (!poll) poll = setInterval(tick, 250);
      } else {
        clearInterval(poll);
        poll = null;
        if (document.hidden) lastPayload = null;
        else if (lastPayload?.playing) send({ ...lastPayload, playing: false, ts: Date.now() });
      }
      return;
    }
    if (video.paused || video.ended) {
      clearInterval(poll);
      poll = null;
      if (document.hidden) {
        lastPayload = null;
      } else if (lastPayload?.playing) {
        send({ ...lastPayload, currentTime: video.currentTime || 0, playing: false, ts: Date.now() });
      }
      return;
    }
    if (!poll) poll = setInterval(tick, 250);
    const payload = extractContext(video);
    if (payload.videoKey !== lastPayload?.videoKey || !lastPayload.playing
        || payload.ts - lastPayload.ts >= 220 || payload.muted !== lastPayload.muted
        || payload.playbackRate !== lastPayload.playbackRate || payload.captionText !== lastPayload.captionText
        || Math.abs(payload.currentTime - lastPayload.currentTime) > 1) send(payload);
  }

  for (const ev of ['play', 'playing', 'timeupdate', 'pause', 'ended', 'seeked', 'loadedmetadata', 'volumechange', 'ratechange']) {
    document.addEventListener(ev, e => {
      if (e.target?.tagName === 'VIDEO') tick();
    }, true);
  }
  document.addEventListener('visibilitychange', tick);
  tick();
})();
