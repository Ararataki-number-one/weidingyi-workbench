import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultDataDir, writeJson } from './config.mjs';

export function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export function createAuth({ dataDir = defaultDataDir } = {}) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, 'auth.json');
  let token;
  function regenerate() {
    const value = randomBytes(24).toString('base64url');
    writeJson(file, { token: value });
    return token = value;
  }
  try {
    token = JSON.parse(readFileSync(file, 'utf8')).token;
    if (typeof token !== 'string' || !/^[\w-]{32}$/.test(token)) throw new Error('Invalid auth.json');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    regenerate();
  }
  function verify(value) {
    return typeof value === 'string' && Buffer.byteLength(value) === 32 &&
      timingSafeEqual(Buffer.from(token), Buffer.from(value));
  }
  function authenticate(req, url = new URL(req.url, 'http://localhost')) {
    const { headers, socket } = req;
    const proxied = Boolean(headers['cf-connecting-ip'] || headers['cf-ray'] || headers['x-forwarded-for'] || headers['x-forwarded-host']);
    const hostName = headers.host?.toLowerCase().replace(/:\d+$/, '');
    const isLoopbackHost = !hostName || hostName === '127.0.0.1' || hostName === 'localhost' || hostName === '[::1]';
    const local = isLoopback(socket.remoteAddress) && !proxied && isLoopbackHost;
    const bearer = headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
    const session = headers.cookie?.match(/(?:^|;\s*)symhub_session=([^;]+)/)?.[1];
    const explicit = verify(bearer) || verify(headers['x-symhub-token']) || verify(url.searchParams.get('token'));
    return { local, explicit, allowed: local || explicit || verify(session) };
  }
  function cookie() {
    return 'symhub_session=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000';
  }
  function pairing(baseUrls) {
    const urls = baseUrls.map(base => new URL('/?token=' + token, base).href);
    const primary = new URL('/?token=' + token, baseUrls[0]);
    const lan = baseUrls.find(u => /^http:\/\/(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.)/i.test(u));
    if (lan && primary.protocol === 'https:') primary.searchParams.set('lan', lan);
    return { token, urls, primaryUrl: primary.href, lanUrl: lan || null, qrSvg: qrSvg(primary.href) };
  }
  function smokeTest() {
    const passed = verify(token) && qrSvg('http://127.0.0.1:4318/?token=' + token).startsWith('<svg');
    return { passed, status: passed ? 'ok' : 'failed', detail: 'Pairing token and offline QR encoder' };
  }
  return { verify, authenticate, regenerate, cookie, pairing, smokeTest };
}

// QR Model 2, byte mode, level L. Versions 1–10 support up to 271 bytes
// (enough for HTTPS Cloudflare Tunnel URL + token + LAN fallback).
function multiply(a, b) {
  let value = 0;
  while (b) {
    if (b & 1) value ^= a;
    b >>>= 1;
    a = (a << 1) ^ ((a & 128) ? 0x11d : 0);
  }
  return value;
}

function parity(block, count) {
  let generator = [1], root = 1;
  for (let i = 0; i < count; i++) {
    generator.push(0);
    for (let j = generator.length - 1; j > 0; j--) generator[j] ^= multiply(generator[j - 1], root);
    root = multiply(root, 2);
  }
  const words = block.concat(Array(count).fill(0));
  for (let i = 0; i < block.length; i++) {
    const factor = words[i];
    for (let j = 0; j <= count; j++) words[i + j] ^= multiply(generator[j], factor);
  }
  return words.slice(block.length);
}

// Version 1..10 level L table: [totalDataBytes, ecBytesPerBlock, group1Blocks, group1Data, group2Blocks, group2Data, alignCenters]
const QR_SPEC = [
  null,
  [19, 7, 1, 19, 0, 0, []],
  [34, 10, 1, 34, 0, 0, [6, 18]],
  [55, 15, 1, 55, 0, 0, [6, 22]],
  [80, 20, 1, 80, 0, 0, [6, 26]],
  [108, 26, 1, 108, 0, 0, [6, 30]],
  [136, 18, 2, 68, 0, 0, [6, 34]],
  [156, 20, 2, 78, 0, 0, [6, 22, 38]],
  [194, 24, 2, 97, 0, 0, [6, 24, 42]],
  [232, 30, 2, 116, 0, 0, [6, 26, 46]],
  [274, 18, 2, 68, 2, 69, [6, 28, 50]],
];

function encode(text) {
  const bytes = Buffer.from(text);
  const version = QR_SPEC.findIndex((s, i) => i > 0 && s[0] >= bytes.length + (i >= 10 ? 3 : 2));
  if (version < 1) throw new RangeError('QR payload exceeds version 10-L');
  const [cap, ecPerBlock, g1, g1Data, g2, g2Data] = QR_SPEC[version];
  const bits = [];
  const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  push(0x4, 4);
  push(bytes.length, version >= 10 ? 16 : 8);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, cap * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    data.push(b);
  }
  for (let i = 0; data.length < cap; i++) data.push(i % 2 ? 0x11 : 0xec);
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < g1; i++) { blocks.push(data.slice(offset, offset + g1Data)); offset += g1Data; }
  for (let i = 0; i < g2; i++) { blocks.push(data.slice(offset, offset + g2Data)); offset += g2Data; }
  const ecBlocks = blocks.map(b => parity(b, ecPerBlock));
  const words = [];
  const maxData = Math.max(...blocks.map(b => b.length));
  for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.length) words.push(b[i]);
  for (let i = 0; i < ecPerBlock; i++) for (const b of ecBlocks) words.push(b[i]);
  return { version, words };
}

const masks = [
  (x,y) => (x+y)%2, (x,y) => y%2, x => x%3, (x,y) => (x+y)%3,
  (x,y) => ((y>>1)+Math.floor(x/3))%2, (x,y) => x*y%2+x*y%3,
  (x,y) => (x*y%2+x*y%3)%2, (x,y) => ((x+y)%2+x*y%3)%2,
];

function matrix({ version, words }, mask) {
  const n = 17 + 4 * version;
  const grid = Array.from({ length: n }, () => Array(n).fill(null));
  for (let i = 0; i < n; i++) grid[6][i] = grid[i][6] = 1 - i % 2;
  const finders = [[3,3], [n-4,3], [3,n-4]];
  for (const [cx, cy] of finders) {
    for (let y = Math.max(cy-4, 0); y <= Math.min(cy+4, n-1); y++) {
      for (let x = Math.max(cx-4, 0); x <= Math.min(cx+4, n-1); x++) {
        const d = Math.max(Math.abs(x-cx), Math.abs(y-cy));
        grid[y][x] = Number(d !== 2 && d !== 4);
      }
    }
  }
  const centers = QR_SPEC[version][6];
  for (const cy of centers) {
    for (const cx of centers) {
      if (grid[cy][cx] !== null) continue;
      for (let y = cy - 2; y <= cy + 2; y++) {
        for (let x = cx - 2; x <= cx + 2; x++) {
          const d = Math.max(Math.abs(x - cx), Math.abs(y - cy));
          grid[y][x] = Number(d !== 1);
        }
      }
    }
  }
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
    const vbits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >> i) & 1;
      const a = Math.floor(i / 3), b = n - 11 + (i % 3);
      grid[a][b] = grid[b][a] = bit;
    }
  }
  let format = (8 | mask) << 10;
  let remainder = format;
  for (let i = 14; i >= 10; i--) if (remainder & (1 << i)) remainder ^= 0x537 << (i - 10);
  format ^= remainder ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const bit = (format >> i) & 1;
    if (i < 8) grid[i < 6 ? i : i+1][8] = grid[8][n-1-i] = bit;
    else grid[8][i === 8 ? 7 : 14-i] = grid[n-15+i][8] = bit;
  }
  grid[n-8][8] = 1;
  let pos = 0, up = true;
  for (let right = n-1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let i = 0; i < n; i++) {
      const y = up ? n-1-i : i;
      for (let x = right; x >= right-1; x--) {
        if (grid[y][x] !== null) continue;
        const bit = (words[pos >> 3] >> (7 - pos % 8)) & 1;
        grid[y][x] = bit ^ Number(masks[mask](x,y) === 0);
        pos++;
      }
    }
    up = !up;
  }
  return grid;
}

function penalty(grid) {
  const n = grid.length;
  let score = 0, dark = 0;
  for (let i = 0; i < n; i++) {
    const row = grid[i];
    for (const line of [row, grid.map(r => r[i])]) {
      const bits = line.join('');
      for (const run of bits.match(/0{5,}|1{5,}/g) || []) score += run.length - 2;
      score += 40 * [...bits.matchAll(/(?=00001011101|10111010000)/g)].length;
    }
    for (let j = 0; j < n; j++) {
      dark += row[j];
      if (i && j && row[j] === row[j-1] && row[j] === grid[i-1][j] && row[j] === grid[i-1][j-1]) score += 3;
    }
  }
  return score + 10 * Math.floor(Math.abs(20 * dark / (n*n) - 10));
}

export function qrSvg(text) {
  const encoded = encode(text);
  let best, min = Infinity;
  for (let i = 0; i < masks.length; i++) {
    const grid = matrix(encoded, i);
    const score = penalty(grid);
    if (score < min) { min = score; best = grid; }
  }
  let path = '';
  best.forEach((row, y) => row.forEach((value, x) => {
    if (value) path += 'M' + (x+4) + ' ' + (y+4) + 'h1v1h-1z';
  }));
  const size = best.length + 8;
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size +
    '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="black" d="' +
    path + '"/></svg>';
}
