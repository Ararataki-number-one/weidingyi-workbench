// Audio acoustic fingerprinting (Shazam v5 protocol) — GPL-3.0-only
// Ported from marin-m/SongRec (GPL-3.0): https://github.com/marin-m/SongRec
// Zero external dependencies: pure JS 2048-pt radix-2 FFT, peak spreading,
// 4-band constellation extraction, CRC-32 binary TLV encoding & discovery call.

import { randomUUID } from 'node:crypto';

const DATA_URI_PREFIX = 'data:audio/vnd.shazam.sig;base64,';
const FFT_SIZE = 2048;

const HANNING = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  HANNING[i] = 0.5 * (1 - Math.cos((2 * Math.PI * (i + 1)) / (FFT_SIZE + 1)));
}

const BITREV = new Uint16Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  let x = i, y = 0;
  for (let b = 0; b < 11; b++) { y = (y << 1) | (x & 1); x >>= 1; }
  BITREV[i] = y;
}

const COS = new Float32Array(FFT_SIZE / 2);
const SIN = new Float32Array(FFT_SIZE / 2);
for (let i = 0; i < FFT_SIZE / 2; i++) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE;
  COS[i] = Math.cos(angle);
  SIN[i] = Math.sin(angle);
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

export function crc32(buf, start = 0) {
  let c = 0xffffffff;
  for (let i = start; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function fft2048(real, imag) {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = BITREV[i];
    if (i < j) {
      let t = real[i]; real[i] = real[j]; real[j] = t;
      t = imag[i]; imag[i] = imag[j]; imag[j] = t;
    }
  }
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = FFT_SIZE / size;
    for (let i = 0; i < FFT_SIZE; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const u = i + j, v = u + half;
        const wr = COS[k], wi = SIN[k];
        const tr = wr * real[v] - wi * imag[v];
        const ti = wr * imag[v] + wi * real[v];
        real[v] = real[u] - tr;
        imag[v] = imag[u] - ti;
        real[u] += tr;
        imag[u] += ti;
      }
    }
  }
}

const FREQ_NEIGHBORS = [-10, -7, -4, -3, 1, 2, 5, 8];
const TIME_OFFSETS = [-53, -45, 165, 172, 179, 186, 193, 200, 214, 221, 228, 235, 242, 249];

export function encodeSignature({ sampleRateHz = 16000, numberSamples, bands }) {
  const rateIds = { 8000: 1, 11025: 2, 16000: 3, 32000: 4, 44100: 5, 48000: 6 };
  const rateId = rateIds[sampleRateHz];
  if (!rateId) throw new Error('Unsupported sample rate: ' + sampleRateHz);

  const chunks = [];
  for (let b = 0; b < 4; b++) {
    const peaks = bands[b] || [];
    if (!peaks.length) continue;
    const parts = [];
    let lastPass = 0;
    for (const p of peaks) {
      if (p.pass - lastPass >= 255) {
        const jump = Buffer.allocUnsafe(5);
        jump.writeUInt8(0xff, 0);
        jump.writeUInt32LE(p.pass >>> 0, 1);
        parts.push(jump);
        lastPass = p.pass;
      }
      const rec = Buffer.allocUnsafe(5);
      rec.writeUInt8((p.pass - lastPass) & 0xff, 0);
      rec.writeUInt16LE(p.mag & 0xffff, 1);
      rec.writeUInt16LE(p.bin & 0xffff, 3);
      parts.push(rec);
      lastPass = p.pass;
    }
    const payload = Buffer.concat(parts);
    const padLen = (4 - (payload.length % 4)) % 4;
    const hdr = Buffer.allocUnsafe(8);
    hdr.writeUInt32LE((0x60030040 + b) >>> 0, 0);
    hdr.writeUInt32LE(payload.length >>> 0, 4);
    chunks.push(hdr, payload);
    if (padLen) chunks.push(Buffer.alloc(padLen));
  }

  const body = Buffer.concat(chunks);
  const totalLen = 48 + 8 + body.length;
  const buf = Buffer.alloc(totalLen);
  buf.writeUInt32LE(0xcafe2580, 0);
  buf.writeUInt32LE((totalLen - 48) >>> 0, 8);
  buf.writeUInt32LE(0x94119c00, 12);
  buf.writeUInt32LE((rateId << 27) >>> 0, 28);
  buf.writeUInt32LE((numberSamples + Math.trunc(sampleRateHz * 0.24)) >>> 0, 40);
  buf.writeUInt32LE(((15 << 19) + 0x40000) >>> 0, 44);
  buf.writeUInt32LE(0x40000000, 48);
  buf.writeUInt32LE((totalLen - 48) >>> 0, 52);
  body.copy(buf, 56);
  buf.writeUInt32LE(crc32(buf, 8), 4);
  return buf;
}

export function decodeSignature(input) {
  const buf = typeof input === 'string'
    ? Buffer.from(input.startsWith(DATA_URI_PREFIX) ? input.slice(DATA_URI_PREFIX.length) : input, 'base64')
    : Buffer.from(input);
  if (buf.length < 56) throw new Error('Invalid Shazam signature: too short');
  if (buf.readUInt32LE(0) !== 0xcafe2580 || buf.readUInt32LE(12) !== 0x94119c00) {
    throw new Error('Invalid Shazam signature: bad magic');
  }
  if (buf.readUInt32LE(4) !== crc32(buf, 8)) throw new Error('Invalid Shazam signature: CRC mismatch');
  if (buf.readUInt32LE(8) !== buf.length - 48) throw new Error('Invalid Shazam signature: bad size');
  const rates = [0, 8000, 11025, 16000, 32000, 44100, 48000];
  const sampleRateHz = rates[buf.readUInt32LE(28) >>> 27];
  if (!sampleRateHz) throw new Error('Invalid Shazam signature: bad sample rate');
  const numberSamples = buf.readUInt32LE(40) - Math.trunc(sampleRateHz * 0.24);
  const bands = [[], [], [], []];
  let pos = 56;
  while (pos + 8 <= buf.length) {
    const bandId = (buf.readUInt32LE(pos) - 0x60030040) >>> 0;
    const size = buf.readUInt32LE(pos + 4);
    pos += 8;
    if (bandId > 3 || pos + size > buf.length) throw new Error('Invalid Shazam signature: bad band');
    let cur = pos, end = pos + size, pass = 0;
    while (cur < end) {
      const delta = buf.readUInt8(cur++);
      if (delta === 0xff) {
        pass = buf.readUInt32LE(cur);
        cur += 4;
      } else {
        pass += delta;
        const mag = buf.readUInt16LE(cur);
        const bin = buf.readUInt16LE(cur + 2);
        cur += 4;
        bands[bandId].push({ pass, mag, bin });
      }
    }
    pos = end + ((4 - (size % 4)) % 4);
  }
  return { sampleRateHz, numberSamples, bands };
}

export function generateSignature(int16Samples) {
  const ring = new Int16Array(FFT_SIZE);
  let ringIdx = 0;
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const fftOutputs = Array.from({ length: 256 }, () => new Float32Array(1025));
  let fftIdx = 0;
  const spreadOutputs = Array.from({ length: 256 }, () => new Float32Array(1025));
  let spreadIdx = 0;
  let numSpread = 0;
  const bands = [[], [], [], []];

  const usable = int16Samples.length - (int16Samples.length % 128);
  for (let offset = 0; offset < usable; offset += 128) {
    for (let i = 0; i < 128; i++) ring[ringIdx + i] = int16Samples[offset + i];
    ringIdx = (ringIdx + 128) & 2047;

    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = ring[(i + ringIdx) & 2047] * HANNING[i];
      im[i] = 0;
    }
    fft2048(re, im);

    const out = fftOutputs[fftIdx];
    for (let i = 0; i <= 1024; i++) {
      const mag = (re[i] * re[i] + im[i] * im[i]) / 131072;
      out[i] = mag > 1e-10 ? mag : 1e-10;
    }
    fftIdx = (fftIdx + 1) & 255;

    const spread = spreadOutputs[spreadIdx];
    spread.set(out);
    for (let pos = 0; pos <= 1022; pos++) {
      let m = spread[pos];
      if (spread[pos + 1] > m) m = spread[pos + 1];
      if (spread[pos + 2] > m) m = spread[pos + 2];
      spread[pos] = m;
    }
    for (let pos = 0; pos <= 1024; pos++) {
      const v = spread[pos];
      for (const former of [1, 3, 6]) {
        const fArr = spreadOutputs[(spreadIdx - former) & 255];
        if (v > fArr[pos]) fArr[pos] = v;
      }
    }
    spreadIdx = (spreadIdx + 1) & 255;
    numSpread++;

    if (numSpread >= 46) {
      const f46 = fftOutputs[(fftIdx - 46) & 255];
      const s49 = spreadOutputs[(spreadIdx - 49) & 255];
      for (let bin = 10; bin <= 1014; bin++) {
        const cur = f46[bin];
        if (cur >= 1 / 64 && cur >= s49[bin - 1]) {
          let maxN = 0;
          for (let k = 0; k < FREQ_NEIGHBORS.length; k++) {
            const v = s49[bin + FREQ_NEIGHBORS[k]];
            if (v > maxN) maxN = v;
          }
          if (cur > maxN) {
            let maxOther = maxN;
            for (let k = 0; k < TIME_OFFSETS.length; k++) {
              const v = spreadOutputs[(spreadIdx + TIME_OFFSETS[k]) & 255][bin - 1];
              if (v > maxOther) maxOther = v;
            }
            if (cur > maxOther) {
              const pass = numSpread - 46;
              const pm = Math.max(Math.log(cur), 1 / 64) * 1477.3 + 6144.0;
              const pmBefore = Math.max(Math.log(f46[bin - 1]), 1 / 64) * 1477.3 + 6144.0;
              const pmAfter = Math.max(Math.log(f46[bin + 1]), 1 / 64) * 1477.3 + 6144.0;
              const v1 = pm * 2 - pmBefore - pmAfter;
              if (v1 <= 0) continue;
              const v2 = ((pmAfter - pmBefore) * 32) / v1;
              const corrBin = (bin * 64 + Math.trunc(v2)) & 0xffff;
              const freqHz = Math.trunc(corrBin * (16000 / 2 / 1024 / 64));
              let band = -1;
              if (freqHz >= 250 && freqHz <= 519) band = 0;
              else if (freqHz >= 520 && freqHz <= 1449) band = 1;
              else if (freqHz >= 1450 && freqHz <= 3499) band = 2;
              else if (freqHz >= 3500 && freqHz <= 5500) band = 3;
              if (band >= 0) {
                bands[band].push({ pass, mag: Math.trunc(pm) & 0xffff, bin: corrBin });
              }
            }
          }
        }
      }
    }
  }

  const binary = encodeSignature({ sampleRateHz: 16000, numberSamples: int16Samples.length, bands });
  return {
    uri: DATA_URI_PREFIX + binary.toString('base64'),
    samplems: Math.trunc((int16Samples.length / 16000) * 1000),
    peakCount: bands.reduce((n, b) => n + b.length, 0),
    binary,
  };
}

const USER_AGENTS = [
  'Dalvik/2.1.0 (Linux; U; Android 10; Pixel 4 Build/QQ3A.200805.001)',
  'Dalvik/2.1.0 (Linux; U; Android 11; SM-G991B Build/RP1A.200720.012)',
  'Dalvik/2.1.0 (Linux; U; Android 12; M2102J20SG Build/SKQ1.211006.001)',
];

export async function recognizeSamples(int16Samples, {
  fetchImpl = globalThis.fetch, timestampMs = Date.now(), signal,
} = {}) {
  const sig = generateSignature(int16Samples);
  if (sig.peakCount < 8) {
    return { matched: false, reason: 'no_peaks', peakCount: sig.peakCount };
  }
  const url = `https://amp.shazam.com/discovery/v5/zh-CN/CN/android/-/tag/${randomUUID().toUpperCase()}/${randomUUID()}?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&video=v3`;
  const ua = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
  const payload = JSON.stringify({
    geolocation: { altitude: 300, latitude: 39.9, longitude: 116.4 },
    signature: { samplems: sig.samplems, timestamp: timestampMs, uri: sig.uri },
    timestamp: timestampMs,
    timezone: 'Asia/Shanghai',
  });
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Language': 'zh_CN', 'User-Agent': ua },
    body: payload,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw Object.assign(new Error('Shazam HTTP ' + res.status), { statusCode: 502 });
  const data = await res.json();
  const track = data?.track;
  const match = Array.isArray(data?.matches) ? data.matches[0] : null;
  if (!track?.title) {
    return { matched: false, retryMs: Number(data?.retryms) || 8000, peakCount: sig.peakCount };
  }
  const metadata = track.sections?.find(s => s.type === 'SONG')?.metadata || [];
  const album = metadata.find(m => /album|专辑/i.test(m.title))?.text || '';
  const lyricsLines = track.sections?.find(s => s.type === 'LYRICS')?.text;
  return {
    matched: true,
    shazamId: String(match?.id || track.key || ''),
    title: String(track.title || '').trim(),
    artist: String(track.subtitle || '').trim(),
    album: String(album).trim(),
    coverUrl: String(track.images?.coverart || '').trim(),
    offsetSec: Number.isFinite(Number(match?.offset)) ? Number(match.offset) : 0,
    timeSkew: Number.isFinite(Number(match?.timeskew)) ? Number(match.timeskew) : 0,
    plainLyrics: Array.isArray(lyricsLines) ? lyricsLines.filter(l => typeof l === 'string') : [],
    samplems: sig.samplems,
  };
}
