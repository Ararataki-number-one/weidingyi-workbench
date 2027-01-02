// Zero-dependency Chinese Pinyin Phonetic Lyric Aligner & Browser Video Song Extractor — GPL-3.0-only
// Uses Node.js built-in GB18030 (GB2312 Level-1 native Pinyin order) + ICU zh-Hans-CN collation fallback
// so live-concert / cover singing ASR locks accurately onto spotless official LRC lines with zero npm deps.

const GB_L1_STARTS = [
  ['a','啊'],['ai','埃'],['an','鞍'],['ang','肮'],['ao','凹'],
  ['ba','八'],['bai','白'],['ban','班'],['bang','邦'],['bao','包'],['bei','杯'],['ben','奔'],['beng','崩'],['bi','逼'],['bian','鞭'],['biao','标'],['bie','憋'],['bin','宾'],['bing','兵'],['bo','拨'],['bu','捕'],
  ['ca','擦'],['cai','猜'],['can','餐'],['cang','仓'],['cao','操'],['ce','厕'],['ceng','层'],['cha','插'],['chai','拆'],['chan','搀'],['chang','昌'],['chao','抄'],['che','车'],['chen','尘'],['cheng','撑'],['chi','吃'],['chong','充'],['chou','抽'],['chu','初'],['chuai','揣'],['chuan','川'],['chuang','疮'],['chui','吹'],['chun','春'],['chuo','戳'],['ci','疵'],['cong','聪'],['cou','凑'],['cu','粗'],['cuan','蹿'],['cui','催'],['cun','村'],['cuo','搓'],
  ['da','搭'],['dai','呆'],['dan','单'],['dang','当'],['dao','刀'],['de','德'],['deng','蹬'],['di','低'],['dian','颠'],['diao','雕'],['die','爹'],['ding','丁'],['diu','丢'],['dong','东'],['dou','兜'],['du','督'],['duan','端'],['dui','堆'],['dun','吨'],['duo','多'],
  ['e','蛾'],['en','恩'],['er','而'],
  ['fa','发'],['fan','帆'],['fang','方'],['fei','飞'],['fen','分'],['feng','丰'],['fo','佛'],['fou','否'],['fu','夫'],
  ['ga','嘎'],['gai','该'],['gan','干'],['gang','刚'],['gao','皋'],['ge','戈'],['gei','给'],['gen','根'],['geng','耕'],['gong','工'],['gou','勾'],['gu','估'],['gua','瓜'],['guai','乖'],['guan','关'],['guang','光'],['gui','归'],['gun','滚'],['guo','锅'],
  ['ha','哈'],['hai','骸'],['han','酣'],['hang','夯'],['hao','豪'],['he','呵'],['hei','黑'],['hen','痕'],['heng','亨'],['hong','轰'],['hou','喉'],['hu','呼'],['hua','花'],['huai','徊'],['huan','欢'],['huang','慌'],['hui','灰'],['hun','昏'],['huo','豁'],
  ['ji','击'],['jia','加'],['jian','奸'],['jiang','江'],['jiao','交'],['jie','阶'],['jin','巾'],['jing','惊'],['jiong','炯'],['jiu','究'],['ju','拘'],['juan','捐'],['jue','撅'],['jun','军'],
  ['ka','喀'],['kai','开'],['kan','刊'],['kang','康'],['kao','考'],['ke','苛'],['ken','肯'],['keng','坑'],['kong','空'],['kou','抠'],['ku','枯'],['kua','夸'],['kuai','块'],['kuan','宽'],['kuang','筐'],['kui','亏'],['kun','昆'],['kuo','扩'],
  ['la','垃'],['lai','来'],['lan','兰'],['lang','郎'],['lao','捞'],['le','勒'],['lei','雷'],['leng','棱'],['li','厘'],['lia','俩'],['lian','联'],['liang','良'],['liao','撩'],['lie','列'],['lin','临'],['ling','伶'],['liu','溜'],['long','龙'],['lou','楼'],['lu','卢'],['lv','驴'],['luan','乱'],['lue','掠'],['lun','轮'],['luo','罗'],
  ['ma','妈'],['mai','埋'],['man','蛮'],['mang','忙'],['mao','猫'],['me','么'],['mei','枚'],['men','门'],['meng','萌'],['mi','眯'],['mian','棉'],['miao','苗'],['mie','灭'],['min','民'],['ming','名'],['miu','谬'],['mo','摸'],['mou','谋'],['mu','母'],
  ['na','拿'],['nai','乃'],['nan','南'],['nang','囊'],['nao','挠'],['ne','呢'],['nei','内'],['nen','嫩'],['neng','能'],['ni','妮'],['nian','拈'],['niang','娘'],['niao','鸟'],['nie','捏'],['nin','您'],['ning','柠'],['niu','牛'],['nong','脓'],['nu','奴'],['nv','女'],['nuan','暖'],['nue','虐'],['nuo','挪'],
  ['o','哦'],['ou','欧'],
  ['pa','啪'],['pai','拍'],['pan','潘'],['pang','庞'],['pao','抛'],['pei','呸'],['pen','喷'],['peng','抨'],['pi','批'],['pian','偏'],['piao','飘'],['pie','撇'],['pin','拼'],['ping','乒'],['po','坡'],['pou','剖'],['pu','扑'],
  ['qi','期'],['qia','掐'],['qian','牵'],['qiang','枪'],['qiao','悄'],['qie','切'],['qin','亲'],['qing','青'],['qiong','穷'],['qiu','秋'],['qu','趋'],['quan','圈'],['que','缺'],['qun','群'],
  ['ran','然'],['rang','瓤'],['rao','饶'],['re','惹'],['ren','人'],['reng','扔'],['ri','日'],['rong','戎'],['rou','柔'],['ru','如'],['ruan','软'],['rui','蕊'],['run','闰'],['ruo','若'],
  ['sa','撒'],['sai','腮'],['san','三'],['sang','桑'],['sao','搔'],['se','瑟'],['sen','森'],['seng','僧'],['sha','砂'],['shai','筛'],['shan','山'],['shang','伤'],['shao','烧'],['she','奢'],['shen','申'],['sheng','升'],['shi','尸'],['shou','收'],['shu','书'],['shua','刷'],['shuai','摔'],['shuan','栓'],['shuang','双'],['shui','谁'],['shun','吮'],['shuo','说'],['si','丝'],['song','松'],['sou','搜'],['su','苏'],['suan','酸'],['sui','虽'],['sun','孙'],['suo','梭'],
  ['ta','他'],['tai','胎'],['tan','坍'],['tang','汤'],['tao','掏'],['te','特'],['teng','藤'],['ti','剔'],['tian','天'],['tiao','挑'],['tie','贴'],['ting','厅'],['tong','通'],['tou','偷'],['tu','凸'],['tuan','湍'],['tui','推'],['tun','吞'],['tuo','托'],
  ['wa','挖'],['wai','歪'],['wan','豌'],['wang','汪'],['wei','危'],['wen','瘟'],['weng','翁'],['wo','挝'],['wu','乌'],
  ['xi','夕'],['xia','瞎'],['xian','仙'],['xiang','乡'],['xiao','肖'],['xie','些'],['xin','芯'],['xing','兴'],['xiong','凶'],['xiu','休'],['xu','戌'],['xuan','宣'],['xue','靴'],['xun','熏'],
  ['ya','压'],['yan','咽'],['yang','央'],['yao','邀'],['ye','椰'],['yi','一'],['yin','阴'],['ying','应'],['yo','哟'],['yong','拥'],['you','优'],['yu','迂'],['yuan','冤'],['yue','曰'],['yun','晕'],
  ['za','匝'],['zai','栽'],['zan','咱'],['zang','赃'],['zao','遭'],['ze','责'],['zei','贼'],['zen','怎'],['zeng','增'],['zha','扎'],['zhai','斋'],['zhan','毡'],['zhang','张'],['zhao','招'],['zhe','遮'],['zhen','真'],['zheng','蒸'],['zhi','之'],['zhong','中'],['zhou','州'],['zhu','珠'],['zhua','抓'],['zhuai','拽'],['zhuan','专'],['zhuang','桩'],['zhui','追'],['zhun','谆'],['zhuo','捉'],['zi','兹'],['zong','宗'],['zou','邹'],['zu','租'],['zuan','钻'],['zui','嘴'],['zun','尊'],['zuo','昨'],
];

// Common Mandarin lyric polyphones where GB2312 primary slot differs from singing pronunciation
const POLYPHONE_OVERRIDES = {
  了: 'le', 着: 'zhe', 地: 'de', 得: 'de', 的: 'de', 曾: 'ceng', 还: 'hai',
  谁: 'shei', 给: 'gei', 没: 'mei', 都: 'dou', 觉: 'jue', 长: 'chang', 乐: 'le',
  重: 'chong', 行: 'xing', 藏: 'cang', 弹: 'tan', 调: 'diao', 难: 'nan',
  散: 'san', 应: 'ying', 似: 'si', 落: 'luo', 露: 'lu', 血: 'xue', 宿: 'su',
  薄: 'bao', 曲: 'qu', 禁: 'jin', 舍: 'she', 盛: 'sheng', 载: 'zai', 尽: 'jin',
  传: 'chuan', 朝: 'zhao', 卷: 'juan', 咽: 'yan', 间: 'jian', 晃: 'huang',
  哼: 'heng', 啊: 'a', 呀: 'ya', 哇: 'wa', 呢: 'ne', 吧: 'ba', 吗: 'ma', 嘛: 'ma',
};

let pinyinMap = null;
let icuAnchors = null;
let zhCollator = null;

function initPinyinTables() {
  if (pinyinMap) return;
  pinyinMap = new Map(Object.entries(POLYPHONE_OVERRIDES));
  zhCollator = new Intl.Collator('zh-Hans-CN', { collation: 'pinyin', sensitivity: 'base' });

  // Decode GB2312 Level-1 (3,755 most frequent simplified Hanzi, stored in exact Pinyin order)
  try {
    const dec = new TextDecoder('gb18030');
    const chars = [];
    for (let hi = 0xB0; hi <= 0xD7; hi++) {
      for (let lo = 0xA1; lo <= 0xFE; lo++) {
        if (hi === 0xD7 && lo >= 0xFA) break;
        chars.push(dec.decode(new Uint8Array([hi, lo])));
      }
    }
    const boundaries = GB_L1_STARTS.map(([py, ch]) => [py, chars.indexOf(ch)]);
    for (let i = 1; i < boundaries.length; i++) {
      let idx = boundaries[i][1];
      if (idx <= 0) continue;
      const curRef = chars[idx];
      const nextRef = i + 1 < boundaries.length && boundaries[i + 1][1] >= 0 ? chars[boundaries[i + 1][1]] : null;
      let moved = 0;
      while (idx > boundaries[i - 1][1] + 1 && moved < 25) {
        const prevCh = chars[idx - 1];
        if (zhCollator.compare(prevCh, curRef) >= 0 && (!nextRef || zhCollator.compare(prevCh, nextRef) < 0)) {
          idx--;
          moved++;
        } else break;
      }
      boundaries[i][1] = idx;
    }
    for (let i = 0; i < boundaries.length; i++) {
      const start = boundaries[i][1];
      if (start < 0) continue;
      const end = i + 1 < boundaries.length && boundaries[i + 1][1] > start ? boundaries[i + 1][1] : chars.length;
      const py = boundaries[i][0];
      for (let j = start; j < end; j++) {
        if (!pinyinMap.has(chars[j])) pinyinMap.set(chars[j], py);
      }
    }
  } catch {
    // Fallback purely to ICU anchors below if gb18030 decoder is absent
  }

  icuAnchors = GB_L1_STARTS
    .filter(([py]) => py !== 'fo' && py !== 'za') // avoid ICU polyphonic anchor inversions
    .concat([['za', '匝'], ['fo', '佛']])
    .map(([py, ch]) => [py, ch])
    .sort((a, b) => zhCollator.compare(a[1], b[1]));
}

export function charToPinyin(ch) {
  initPinyinTables();
  const cached = pinyinMap.get(ch);
  if (cached) return cached;
  // Rare / Level-2 / Traditional Hanzi fallback via ICU zh-Hans-CN collation
  let lo = 0, hi = icuAnchors.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (zhCollator.compare(icuAnchors[mid][1], ch) <= 0) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  const py = icuAnchors[ans]?.[0] || '';
  if (pinyinMap.size < 12_000) pinyinMap.set(ch, py);
  return py;
}

const INITIAL_RE = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])/;

function splitSyllable(py) {
  if (!py) return { ini: '', fin: '' };
  const m = INITIAL_RE.exec(py);
  const ini = m ? m[1] : '';
  const fin = py.slice(ini.length);
  return { ini, fin };
}

function normInitial(ini) {
  if (ini === 'zh') return 'z';
  if (ini === 'ch') return 'c';
  if (ini === 'sh') return 's';
  if (ini === 'n') return 'l';
  if (ini === 'f') return 'h';
  if (ini === 'r') return 'l';
  return ini;
}

function normFinal(fin) {
  if (fin === 'ang') return 'an';
  if (fin === 'eng') return 'en';
  if (fin === 'ing') return 'in';
  if (fin === 'iang') return 'ian';
  if (fin === 'uang') return 'uan';
  if (fin === 'iong') return 'ong';
  if (fin === 'ue' || fin === 've') return 'ie';
  if (fin === 'ui') return 'ei';
  if (fin === 'un') return 'en';
  return fin;
}

export function tokenizePhonetic(text) {
  const s = String(text || '').toLowerCase();
  const tokens = [];
  let word = '';
  const flushWord = () => {
    if (!word) return;
    tokens.push({ ch: word, py: word, ini: word[0] || '', fin: word.slice(-2), isCjk: false });
    word = '';
  };
  for (const ch of s) {
    const code = ch.codePointAt(0);
    if (code >= 0x4E00 && code <= 0x9FFF) {
      flushWord();
      const py = charToPinyin(ch);
      const { ini, fin } = splitSyllable(py);
      tokens.push({ ch, py, ini, fin, nIni: normInitial(ini), nFin: normFinal(fin), isCjk: true });
    } else if ((code >= 0x61 && code <= 0x7A) || (code >= 0x30 && code <= 0x39)) {
      word += ch;
    } else {
      flushWord();
    }
  }
  flushWord();
  return tokens;
}

export function toPinyin(text) {
  return tokenizePhonetic(text).map(t => t.py).join(' ');
}

export function syllableSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a.ch === b.ch) return 1.0;
  if (a.isCjk && b.isCjk) {
    if (a.py && a.py === b.py) return 0.88;
    const sameIni = a.ini && a.ini === b.ini;
    const nearIni = a.nIni && a.nIni === b.nIni;
    const sameFin = a.fin && a.fin === b.fin;
    const nearFin = a.nFin && a.nFin === b.nFin;
    if (nearIni && sameFin) return 0.72;
    if (sameIni && nearFin) return 0.70;
    if (nearIni && nearFin) return 0.58;
    if (sameFin && a.fin.length >= 2) return 0.48;
    if (nearFin && a.nFin.length >= 2) return 0.40;
    // Vowel-ending rhyme match during stretched singing (e.g. chan vs shang share -an/-ang nucleus)
    if (a.nFin && b.nFin && (a.nFin.endsWith(b.nFin) || b.nFin.endsWith(a.nFin))) return 0.34;
    return 0;
  }
  if (!a.isCjk && !b.isCjk) {
    const x = a.ch, y = b.ch;
    if (x === y) return 1.0;
    if (x.length >= 3 && y.length >= 3 && (x.startsWith(y) || y.startsWith(x))) return 0.72;
    if (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x))) return 0.55;
  }
  return 0;
}

const CREDIT_LINE_RE = /^\s*(?:作词|作曲|编曲|词|曲|演唱|歌手|原唱|制作人|监制|出品|出品人|混音|母带|录音|和声|吉他|贝斯|鼓|弦乐|钢琴|键盘|配唱|企划|统筹|发行|版权|词曲|词\s*[:：]|曲\s*[:：]|制作|词作者|曲作者|作词作曲|编写|编配|混音师|录音师|母带处理|lyrics?|composer|music|vocals?|arrang(?:e|er|ement)|mix(?:ing)?|master(?:ing)?|producer|op|sp)(?:\s*by)?\s*[:：\-]/i;

export function isCreditLine(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (CREDIT_LINE_RE.test(s) || /^(?:纯音乐[，, ]*请欣赏|此歌曲为纯音乐|暂无歌词|本歌曲为纯音乐)/.test(s)) return true;
  // Pure song title header like "埋葬冬天 - 汪苏泷" at time 00:00
  if (/^[^\s]{1,20}\s*[-—–]\s*[^\s]{1,16}$/.test(s)) return true;
  return false;
}

// Local sequence alignment (banded Smith-Waterman) scoring how strongly target line appears in rolling ASR window.
// Handles dropped syllables, inserted filler sounds, and concert homophones ("不是变成了上面" -> "不是变成了缠绵").
export function phoneticWindowScore(asrTokens, lineTokens) {
  const m = lineTokens.length;
  const n = asrTokens.length;
  if (m < 2 || n < 2) return { score: 0, matched: 0, endRatio: 0 };

  const GAP = -0.35;
  const MISMATCH = -0.22;
  let prev = new Float32Array(n + 1);
  let prevMatch = new Uint16Array(n + 1);
  let bestVal = 0;
  let bestEndJ = 0, bestEndI = 0;
  let bestMatched = 0;

  for (let i = 1; i <= m; i++) {
    const curr = new Float32Array(n + 1);
    const currMatch = new Uint16Array(n + 1);
    const lt = lineTokens[i - 1];
    for (let j = 1; j <= n; j++) {
      const sim = syllableSimilarity(lt, asrTokens[j - 1]);
      const diagDelta = sim >= 0.34 ? sim : MISMATCH;
      let val = prev[j - 1] + diagDelta;
      let cnt = prevMatch[j - 1] + (sim >= 0.40 ? 1 : 0);

      const up = prev[j] + GAP;
      if (up > val) { val = up; cnt = prevMatch[j]; }
      const left = curr[j - 1] + GAP;
      if (left > val) { val = left; cnt = currMatch[j - 1]; }
      if (val <= 0) { val = 0; cnt = 0; }

      curr[j] = val;
      currMatch[j] = cnt;
      if (val > bestVal || (val === bestVal && j > bestEndJ)) {
        bestVal = val;
        bestEndJ = j;
        bestEndI = i;
        bestMatched = cnt;
      }
    }
    prev = curr;
    prevMatch = currMatch;
  }

  // Coverage against the line length (also reward strong partial match on very long 12+ char lines)
  const denom = Math.min(m, Math.max(4, Math.min(n + 1, m)));
  const normScore = bestVal / denom;
  const lineCoverage = bestMatched / m;
  const score = Math.min(1, normScore * 0.72 + lineCoverage * 0.28);
  return {
    score: Number(score.toFixed(4)),
    matched: bestMatched,
    endRatio: bestEndJ / n,
    // A clean suffix can finish the line even if its opening was outside the window.
    completion: bestEndI / m,
  };
}

// Align a rolling 3-4s ASR transcript to official LRC lines, returning the single best active line.
// Handles multi-clause lines ("还记得那一年 牵你手逛海边"), favors forward progression, and computes exact completion ratio!
export function alignRollingTextToLrc(asrText, lrcLines, currentIdx = -1) {
  const asrTokens = tokenizePhonetic(asrText);
  // Reject ultra-short 1-2 char hallucinations ("上面", "嗯啊") so concert interludes never false-jump
  if (asrTokens.length < 3 || !Array.isArray(lrcLines) || !lrcLines.length) return null;

  let best = null;
  for (let i = 0; i < lrcLines.length; i++) {
    const item = lrcLines[i];
    if (!item?.text || isCreditLine(item.text)) continue;
    const lineTokens = item._phonetic || (item._phonetic = tokenizePhonetic(item.text));
    if (lineTokens.length < 2) continue;

    let res = phoneticWindowScore(asrTokens, lineTokens);
    let completion = res.completion;

    // Multi-clause NetEase lines (e.g. "还记得那一年 牵你手逛海边"): also score each clause independently
    // so singing the first or second half cleanly locks without being penalized by the un-sung half!
    if (lineTokens.length >= 9 && /[\s,，、；;]/.test(item.text)) {
      const clauses = item._clauses || (item._clauses = item.text
        .split(/[\s,，、；;]+/)
        .map(part => tokenizePhonetic(part)));
      let offset = 0;
      for (const clause of clauses) {
        const cr = phoneticWindowScore(asrTokens, clause);
        if (cr.matched >= 3 && cr.score > res.score + 0.04) {
          res = cr;
          completion = (offset + cr.completion * clause.length) / lineTokens.length;
        }
        offset += clause.length;
      }
    }

    // Require at least 3 matched syllables (or 100% of a 2-char lyric line with >= 0.85 score)
    if (res.matched < 3 && !(lineTokens.length === 2 && res.matched === 2 && res.score >= 0.85)) continue;

    const isForwardWindow = currentIdx >= 0 && i >= currentIdx && i <= currentIdx + 6;
    const isNearForward = currentIdx >= 0 && i > currentIdx + 6 && i <= currentIdx + 12;
    const isRecentBackward = currentIdx >= 0 && i >= Math.max(0, currentIdx - 1) && i < currentIdx;

    // Bonus for lines ending near the newest edge of the rolling window (what's being sung RIGHT NOW)
    const recencyBonus = res.endRatio >= 0.60 ? 0.09 * res.endRatio : 0;
    const seqBonus = isForwardWindow ? 0.12 : isNearForward ? 0.05 : isRecentBackward ? 0.03 : 0;
    const lenBonus = res.matched >= 5 ? 0.04 : 0;
    const ranked = res.score + recencyBonus + seqBonus + lenBonus;

    // Adaptive confidence threshold: slightly looser when >=4 syllables align cleanly so noisy live concerts lock fast
    const minRaw = isForwardWindow
      ? (res.matched >= 4 ? 0.42 : 0.48)
      : (res.matched >= 5 ? 0.49 : res.matched >= 4 ? 0.53 : 0.60);
    if (res.score < minRaw) continue;

    if (!best || ranked > best.ranked) {
      best = {
        index: i,
        line: item,
        score: res.score,
        ranked: Number(ranked.toFixed(4)),
        matched: res.matched,
        completion: Number(completion.toFixed(2)),
        endRatio: Number(res.endRatio.toFixed(2)),
      };
    }
  }
  return best;
}

const LIVE_COVER_RE = /演唱会|现场|live|翻唱|钢琴版|吉他版|清唱|改编|cover|追星|直拍|饭拍|巡演|音乐节|合唱|dj|remix|变速|剪辑|弹唱|纯享|合集|第\d+集|前奏|副歌|高能|伴奏|卡拉ok|acoustic|unplugged|fancam|concert|tour|day\s*\d/i;
const SITE_SUFFIX_RE = /\s*[-_|–—]\s*(?:哔哩哔哩|bilibili|youtube|抖音.*|西瓜视频|腾讯视频|爱奇艺|优酷|music\.163|qq音乐).*$/i;
const SITE_PREFIX_RE = /^(?:抖音|douyin|tiktok|哔哩哔哩|bilibili|youtube)\s*[-_|–—·]\s*/i;
const GENERIC_DOUYIN_RE = /^(?:抖音.*|记录美好生活|抖音精选.*|douyin.*|tiktok.*|哔哩哔哩.*|bilibili.*|youtube|推荐|精选|首页|搜索|发现)$/i;
const ORIGINAL_SOUND_RE = /创作的原声|的原声|原声\s*[-–—]?$/;

function cleanPiece(s) {
  return String(s || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const FANDOM_OR_NOISE_TAG_RE = /^(?:我的|今日|每日|热门|推荐|音乐|歌曲|好听|单曲循环|怀旧|经典|神级|开口|宝藏|追星|日常|搞笑|情感|文案|治愈|氛围感|华语乐坛|流行音乐|音乐分享|好歌推荐|听歌|唱歌|华语经典|宝藏歌手|音乐现场|演出现场|嘉年华|完整版|谦友|小泷包|杰迷|歌迷|粉丝|后援会|应援|舞台|直拍|饭拍|造型|穿搭|路透|接机|花絮|幕后|二创|混剪|卡点|苏璞|老薛|周董|杰伦|天外来物|摩天大楼|大娱乐家|十万伏特|明日世界|时光机|巡演|安利|纯享版)$/i;

function cleanArtistTag(tag) {
  let s = cleanPiece(tag).replace(/^[#@]+/, '');
  // Strip common concert/tour suffixes attached to artist hashtags, e.g. "#汪苏泷演唱会" or "#汪苏泷明日世界"
  s = s.replace(/(?:演唱会|巡演|巡回演唱会|明日世界|十万伏特|大娱乐家|天外来物|摩天大楼|音乐节|现场|青岛|杭州|北京|上海|广州|深圳|成都|南京|武汉|重庆|长沙|厦门|苏州|西安|天津|live|official|官方).*$/i, '').trim();
  if (!s || s.length > 18 || LIVE_COVER_RE.test(s) || FANDOM_OR_NOISE_TAG_RE.test(s) || /^(?:我的|今日|每日|热门|推荐|音乐|歌曲|好听|单曲循环|怀旧|经典|神级现场|开口跪|宝藏)/.test(s)) {
    return '';
  }
  return s;
}

// Parse song title, artist, and live/cover hint from Browser Extension DOM context
// Tested against real Douyin concert posts:
//   - "有种朝圣感的《曙光》 #汪苏泷 #汪苏泷明日世界 #汪苏泷杭州演唱会 day5"
//   - "钢琴版《巴赫旧约》 ❤️\n窗外摇曳着紫色的风铃 ... @汪苏泷 #汪苏泷演唱会 #巴赫旧约"
//   - "天冷了 适合听《埋葬冬天》 #汪苏泷 #我的追星现场 #汪苏泷明日世界 #汪苏泷青岛 #埋葬冬天"
export function extractSongFromBrowserContext(ctx = {}) {
  const site = String(ctx.site || '').toLowerCase();
  const rawTitle = cleanPiece(ctx.title || '');
  const rawDesc = cleanPiece(ctx.desc || '');
  const rawMusic = cleanPiece(ctx.musicTitle || '');
  const rawChapter = cleanPiece(ctx.chapterTitle || '');
  const rawAuthor = cleanPiece(ctx.author || '').replace(/^@+/, '');
  const hashtags = Array.isArray(ctx.hashtags) ? ctx.hashtags.map(cleanPiece).filter(Boolean) : [];
  const mentions = Array.isArray(ctx.mentions) ? ctx.mentions.map(cleanPiece).filter(Boolean) : [];

  const combined = [rawTitle, rawDesc, rawMusic, rawChapter, ...hashtags, ...mentions].filter(Boolean).join(' ');
  const isLiveOrCover = LIVE_COVER_RE.test(combined);

  const generic = s => GENERIC_DOUYIN_RE.test(s) || ORIGINAL_SOUND_RE.test(s)
    || /^(?:[48]k|hd|1080p|60fps|高音质|高清|超清|无损|官方|完整版|现场|演出现场|纯享|翻唱|演唱会|直拍|饭拍|live|mv|official|修复|中字|双语|歌词|版|视频|音乐|神级现场|前奏|开场|片头|片尾|介绍|聊天|互动|花絮|talking|intro|outro|encore|安可|总结|结尾|[ ·\-])+$/i.test(s);
  const tags = [...new Set([...hashtags, ...Array.from(combined.matchAll(/#([^\s#@《》「」【】，。！？,.!?]{2,20})/g), m => m[1])]
    .map(t => t.replace(/^#/, '').trim()).filter(t => t && !generic(t)))];
  const names = [...mentions, ...Array.from(combined.matchAll(/@([^\s#@《》「」【】，。！？,.!?]{2,18})/g), m => m[1])]
    .filter(m => !(isLiveOrCover && m.replace(/^@/, '') === rawAuthor));
  const artistsFor = (titles, explicit = '') => {
    const excluded = titles.map(t => t.toLowerCase());
    const candidates = [explicit, ...names, ...tags].flatMap(s => s.split(/[、/&＆]+/))
      .filter(s => !generic(s)).map(cleanArtistTag)
      .filter(s => s.length >= 2 && !generic(s) && !excluded.includes(s.toLowerCase()));
    return [...new Set(candidates)];
  };
  const result = (title, via, explicit = '', extraTitles = [], confidence = 'high') => {
    const artists = artistsFor([title, ...extraTitles], explicit);
    return { title, artist: artists[0] || '', artists, extraTitles, confidence, via,
      isLiveOrCover: isLiveOrCover || extraTitles.length > 0 };
  };

  // Strategy 0: Active player chapter bar (e.g. Douyin "第1章：发如雪" / "第4章：龙拳+双截棍", YouTube/Bilibili chapters)
  if (rawChapter) {
    const chBody = rawChapter.replace(/^第\s*\d+\s*章\s*[:：]\s*/, '').replace(/[《》「」【】]/g, '').trim();
    const parts = chBody.split(/[+＋、/＆&]+/).map(p => p.trim()).filter(p => p.length >= 2 && p.length <= 36 && !generic(p));
    if (parts.length) {
      return result(parts[0], 'chapter', '', parts.slice(1, 3), 'high');
    }
  }

  const quotedSource = [rawDesc, rawTitle, ORIGINAL_SOUND_RE.test(rawMusic) ? '' : rawMusic].join(' ');
  const quoted = [...quotedSource.matchAll(/《([^》]{1,40})》|「([^」]{1,40})」|【([^】]{1,40})】/g)];
  const allQuoted = [...new Set(quoted.map(m => (m[1] || m[2] || m[3]).trim()).filter(t => t && !generic(t)))];
  if (allQuoted.length) {
    const [title, ...extra] = allQuoted;
    const first = quoted.find(m => (m[1] || m[2] || m[3]).trim() === title);
    const before = quotedSource.slice(0, first.index).replace(/【[^】]+】/g, ' ').trim().split(/\s+/).at(-1);
    const explicit = before && before.length <= 12 && !LIVE_COVER_RE.test(before) && !generic(before)
      && !/[的版听唱来看最好]$|[#@]/.test(before) ? before : '';
    const barArtist = !ORIGINAL_SOUND_RE.test(rawMusic) && rawMusic.match(/[-—–]\s*([^-—–]+)$/)?.[1];
    return result(title, 'quoted', [explicit, barArtist].filter(Boolean).join('/'), extra);
  }

  // Strategy 2: Douyin / Music bar explicit "Song - Artist" (ignoring "@user创作的原声")
  if (rawMusic && !ORIGINAL_SOUND_RE.test(rawMusic) && !GENERIC_DOUYIN_RE.test(rawMusic)) {
    const cleanedMusic = rawMusic.replace(/^[♫♪🎵🎶]+\s*/u, '').replace(SITE_SUFFIX_RE, '').trim();
    const dash = /^([^-\u2014\u2013]{1,48})\s*[-\u2014\u2013]\s*([^-\u2014\u2013]{1,32})$/.exec(cleanedMusic);
    if (dash) {
      // Douyin music bar is usually "歌名 - 歌手"; YouTube/Bilibili is "Artist - Title"
      const a = dash[1].trim(), b = dash[2].trim();
      if (generic(a) || generic(b)) return null;
      const songFirst = site === 'douyin' || site === 'tiktok' || /^[♫♪🎵🎶]/u.test(rawMusic);
      return result(songFirst ? a : b, 'music-bar', songFirst ? b : a);
    }
    if (cleanedMusic.length >= 2 && cleanedMusic.length <= 36 && !generic(cleanedMusic)) {
      return result(cleanedMusic, 'music-bar', '', [], 'medium');
    }
  }

  // Strategy 3: Bilibili / YouTube "Artist - Song" title pattern (ignore generic Douyin page titles like "抖音-记录美好生活")
  const cleanedTitle = rawTitle
    .replace(SITE_SUFFIX_RE, '')
    .replace(SITE_PREFIX_RE, '')
    .replace(/【[^】]{1,28}】/g, ' ')
    .replace(/\[[^\]]{1,28}\]/g, ' ')
    .replace(/[(（](?:[^)）]*(?:official|mv|music video|live|完整版|高清|歌词|lyrics?|audio|官方|纯享|现场|翻唱|4k|60fps|hd|hi-?res))[^)）]*[)）]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanedTitle && !GENERIC_DOUYIN_RE.test(cleanedTitle)) {
    const dash = /^([^-\u2014\u2013]{1,36})\s*[-\u2014\u2013]\s*([^-\u2014\u2013]{1,48})$/.exec(cleanedTitle);
    if (dash && !GENERIC_DOUYIN_RE.test(dash[1].trim()) && !GENERIC_DOUYIN_RE.test(dash[2].trim())) {
      return result(dash[2].trim(), 'title-dash', dash[1].trim());
    }
  }

  // Strategy 4: Douyin/Bilibili posts without 《》 that list explicit #artist and #song hashtags (e.g. "#汪苏泷 #埋葬冬天" or "#周杰伦广州演唱会 #发如雪")
  const cleanTags = tags.filter(t =>
    t.length >= 2 && t.length <= 14 && !LIVE_COVER_RE.test(t) && !GENERIC_DOUYIN_RE.test(t) && !generic(t) &&
    !FANDOM_OR_NOISE_TAG_RE.test(t)
  );
  if (cleanTags.length >= 2) {
    // Treat hashtags as hints until a real synchronized lyric is found.
    const hintArtists = artistsFor([cleanTags[1]]);
    const artist = hintArtists[0] || cleanTags[0];
    return {
      title: cleanTags[1],
      artist,
      artists: hintArtists.length ? hintArtists : [cleanTags[0]],
      extraTitles: [],
      candidateTags: cleanTags.slice(0, 4),
      isLiveOrCover: true,
      confidence: 'low',
      via: 'hashtag',
    };
  }
  const [artistHint] = artistsFor(cleanTags);
  if (cleanTags.length === 1 && artistHint && artistHint.toLowerCase() !== cleanTags[0].toLowerCase()) {
    return {
      title: cleanTags[0],
      artist: artistHint,
      artists: [artistHint],
      extraTitles: [],
      candidateTags: cleanTags,
      isLiveOrCover: true,
      confidence: 'low',
      via: 'hashtag',
    };
  }
  const [fallbackArtist] = artistsFor([]);
  if (artistHint || fallbackArtist) {
    const a = artistHint || fallbackArtist;
    return { title: '', artist: a, artists: [a], extraTitles: [], isLiveOrCover: true, confidence: 'hint', via: 'artist-only' };
  }

  return null;
}
