// Undef Browser Companion Popup Controller (GPL-3.0-only)

const $ = id => document.getElementById(id);
const strategyLabels = {
  'browser-clock': '进度精准同步',
  'pinyin-live': '现场拼音锁句',
  'browser-cc': '原片字幕',
  shazam: '听歌识曲',
  'asr-speech': '语音听写',
  livecaptions: 'Win11 字幕',
};

function render(res) {
  const pill = $('hub-pill');
  if (!res?.ok) {
    pill.textContent = '未连接 Undef';
    pill.className = 'pill err';
    $('song-title').textContent = '请先启动本地 Undef 桌面端';
    $('strategy-tag').textContent = '离线';
    $('cur-line').textContent = res?.error || '127.0.0.1:4318 未响应';
    $('next-line').textContent = '';
    return;
  }
  const s = res.data || {};
  pill.textContent = s.browserConnected ? `已同步 · ${s.browserSite || 'web'}` : '已连接 Hub';
  pill.className = 'pill ok';
  $('strategy-tag').textContent = strategyLabels[s.syncStrategy] || (s.mode === 'lyrics' ? '歌词同步' : '待机');

  if (s.track?.title) {
    $('song-title').textContent = s.track.artist ? `${s.track.title} · ${s.track.artist}` : s.track.title;
  } else if (s.mode === 'captions') {
    $('song-title').textContent = '视频实时字幕';
  } else {
    $('song-title').textContent = '等待视频歌曲…';
  }

  if (s.mode === 'lyrics') {
    if (s.currentLine) {
      $('cur-line').textContent = s.currentLine;
      $('next-line').textContent = s.nextLine ? `下一句：${s.nextLine}` : '';
    } else {
      $('cur-line').textContent = s.anchored ? '间奏中…' : '已加载官方歌词，正在听唱句精准定位…';
      $('next-line').textContent = s.window?.[0]?.text ? `首句预览：${s.window[0].text}` : '';
    }
  } else if (s.mode === 'captions') {
    $('cur-line').textContent = s.caption || '等待字幕…';
    $('next-line').textContent = '';
  } else if (s.mode === 'asr') {
    $('cur-line').textContent = s.currentLine || '实时听写中…';
    $('next-line').textContent = '';
  } else {
    $('cur-line').textContent = '正在监听当前标签页视频…';
    $('next-line').textContent = s.error || '';
  }
}

function refresh() {
  chrome.runtime.sendMessage({ type: 'GET_STATUS' }, render);
}

$('btn-minus').onclick = () => {
  chrome.runtime.sendMessage({ type: 'NUDGE', delta: -0.5 }, res => {
    $('msg').textContent = res?.ok ? `已微调偏移：${res.data.offsetDeltaSec}s` : '微调失败';
    refresh();
  });
};

$('btn-plus').onclick = () => {
  chrome.runtime.sendMessage({ type: 'NUDGE', delta: 0.5 }, res => {
    $('msg').textContent = res?.ok ? `已微调偏移：${res.data.offsetDeltaSec}s` : '微调失败';
    refresh();
  });
};

$('btn-rec').onclick = () => {
  $('msg').textContent = '正在重新同步/识曲…';
  chrome.runtime.sendMessage({ type: 'RECOGNIZE' }, res => {
    $('msg').textContent = res?.ok ? '已完成同步' : (res?.error || '识曲失败');
    render(res);
  });
};

$('btn-select').onclick = () => {
  const title = $('in-title').value.trim();
  const artist = $('in-artist').value.trim();
  if (!title) {
    $('msg').textContent = '请先输入歌曲名称';
    return;
  }
  $('msg').textContent = `正在加载《${title}》官方歌词…`;
  chrome.runtime.sendMessage({ type: 'SELECT_SONG', payload: { title, artist, liveMode: true } }, res => {
    if (res?.ok) {
      $('msg').textContent = res.data?.totalLines ? `已加载 ${res.data.totalLines} 句官方歌词，唱到即锁！` : (res.data?.error || '未找到歌词');
      render(res);
    } else {
      $('msg').textContent = res?.error || '指定歌曲失败';
    }
  });
};

$('in-title').addEventListener('keydown', e => {
  if (e.key === 'Enter') $('btn-select').click();
});

refresh();
setInterval(refresh, 900);
