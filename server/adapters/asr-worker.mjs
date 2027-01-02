// Dedicated worker_threads runtime for sherpa-onnx-node — GPL-3.0-only
// Keeps ALL synchronous C++ ONNX inference (Streaming Zipformer, SenseVoiceSmall, UVR MDX-Net)
// completely off the Hub's main event loop so HTTP, browser video switches, and overlay polling stay < 2ms!

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

const { asrDir, modelName, streamingModel, uvrFile } = workerData;
const modelsRoot = join(asrDir, 'models');
const pkgJson = join(asrDir, 'package.json');
const nodeMod = join(asrDir, 'node_modules', 'sherpa-onnx-node');
const modelFile = join(modelsRoot, modelName, 'model.int8.onnx');
const tokensFile = join(modelsRoot, modelName, 'tokens.txt');
const streamDir = join(modelsRoot, streamingModel);
const streamEncoder = join(streamDir, 'encoder.int8.onnx');
const streamDecoder = join(streamDir, 'decoder.onnx');
const streamJoiner = join(streamDir, 'joiner.int8.onnx');
const streamTokens = join(streamDir, 'tokens.txt');
const uvrPath = join(modelsRoot, uvrFile);

let sherpa = null;
let offlineRec = null;
let onlineRec = null;
let uvrSep = null;

// Streaming Zipformer state (raw 16kHz audio — NO telephony GTCRN denoiser, which degrades singing!)
let stream = null;
let streamStartWallMs = 0;
let fedSamples = 0;
let lastText = '';

function cleanAsrText(raw) {
  let text = String(raw || '')
    .replace(/<\|[^|]+\|>/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  text = text.replace(/^[，。,.!?！？、；;:\-—\s]+|[，。,.!?！？、；;:\-—\s]+$/g, '').trim();
  if (!text || /^([嗯啊哦噢呃哈嘿呀嘛呢吧哇哟噢哦诶唉]+|[a-zA-Z])$/i.test(text)) return '';
  if (text.length < 2) return '';
  return text;
}

function loadSherpa() {
  if (sherpa) return sherpa;
  if (!existsSync(nodeMod)) return null;
  const req = createRequire(pkgJson);
  sherpa = req('sherpa-onnx-node');
  return sherpa;
}

function ensureOffline() {
  if (offlineRec) return true;
  if (!existsSync(modelFile) || !existsSync(tokensFile)) return false;
  const mod = loadSherpa();
  if (!mod) return false;
  offlineRec = new mod.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: modelFile, useInverseTextNormalization: 1 },
      tokens: tokensFile,
      numThreads: 4,
      provider: 'cpu',
      debug: 0,
    },
  });
  return true;
}

function ensureStreaming() {
  if (onlineRec) return true;
  if (!existsSync(streamEncoder) || !existsSync(streamDecoder) || !existsSync(streamJoiner) || !existsSync(streamTokens)) return false;
  const mod = loadSherpa();
  if (!mod?.OnlineRecognizer) return false;
  onlineRec = new mod.OnlineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: streamEncoder,
        decoder: streamDecoder,
        joiner: streamJoiner,
      },
      tokens: streamTokens,
      numThreads: 4,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    enableEndpoint: 1,
    rule1MinTrailingSilence: 2.0,
    rule2MinTrailingSilence: 0.9,
    rule3MinUtteranceLength: 12,
  });
  stream = onlineRec.createStream();
  return true;
}

function ensureUvr() {
  if (uvrSep) return true;
  if (!existsSync(uvrPath)) return false;
  const mod = loadSherpa();
  if (!mod?.OfflineSourceSeparation) return false;
  uvrSep = new mod.OfflineSourceSeparation({
    model: { uvr: { model: uvrPath }, numThreads: 4, debug: 0, provider: 'cpu' },
  });
  return true;
}

function resetStream(wallMs = Date.now()) {
  if (onlineRec) stream = onlineRec.createStream();
  streamStartWallMs = wallMs;
  fedSamples = 0;
  lastText = '';
}

function statusPayload() {
  return {
    loaded: Boolean(offlineRec || onlineRec),
    streamingLoaded: Boolean(onlineRec),
    uvrLoaded: Boolean(uvrSep),
  };
}

parentPort.on('message', msg => {
  const { id, cmd } = msg || {};
  try {
    if (cmd === 'warmup') {
      ensureStreaming();
      ensureOffline();
      // Keep UVR lazy-loaded (only if actually needed for an extremely noisy clip)
      parentPort.postMessage({ id, ok: true, status: statusPayload() });
      return;
    }

    if (cmd === 'stream_reset') {
      resetStream(msg.wallMs || Date.now());
      if (id) parentPort.postMessage({ id, ok: true });
      return;
    }

    if (cmd === 'stream_push') {
      if (!ensureStreaming() || !msg.samples?.length) {
        parentPort.postMessage({ id, ok: true, result: null, status: statusPayload() });
        return;
      }
      if (!stream) stream = onlineRec.createStream();
      const int16 = msg.samples;
      const chunkEndedAtMs = msg.endedAt || Date.now();
      const chunkDurMs = (int16.length / 16000) * 1000;
      if (!streamStartWallMs) streamStartWallMs = chunkEndedAtMs - chunkDurMs;

      const f32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) f32[i] = int16[i] / 32768;

      stream.acceptWaveform({ sampleRate: 16000, samples: f32 });
      fedSamples += int16.length;
      while (onlineRec.isReady(stream)) onlineRec.decode(stream);

      const res = onlineRec.getResult(stream);
      const text = cleanAsrText(res?.text || '');
      const tokens = Array.isArray(res?.tokens) ? res.tokens : [];
      const timestamps = Array.isArray(res?.timestamps) ? res.timestamps : [];
      const lastTokenSec = timestamps.length ? Number(timestamps[timestamps.length - 1]) : (fedSamples / 16000);
      const lastTokenWallMs = streamStartWallMs + lastTokenSec * 1000;
      const changed = text !== lastText;
      lastText = text;

      const out = {
        text,
        tokens,
        timestamps,
        changed,
        streamStartWallMs,
        lastTokenSec,
        lastTokenWallMs,
        fedSec: fedSamples / 16000,
      };
      if (onlineRec.isEndpoint(stream) || fedSamples >= 16000 * 12) {
        resetStream(chunkEndedAtMs);
      }
      parentPort.postMessage({ id, ok: true, result: out, status: statusPayload() });
      return;
    }

    if (cmd === 'transcribe') {
      if (!ensureOffline() || !msg.samples?.length) {
        parentPort.postMessage({ id, ok: true, text: '', status: statusPayload() });
        return;
      }
      const int16 = msg.samples;
      let samples = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) samples[i] = int16[i] / 32768;
      let sampleRate = 16000;

      if (msg.isolateVocals && int16.length >= 16000 && ensureUvr()) {
        try {
          const sep = uvrSep.process({ samples: [samples], sampleRate: 16000 });
          if (sep?.stems?.[0]?.[0]?.length) {
            samples = sep.stems[0][0];
            sampleRate = sep.sampleRate || 44100;
          }
        } catch {}
      }

      const st = offlineRec.createStream();
      st.acceptWaveform({ sampleRate, samples });
      offlineRec.decode(st);
      const res = offlineRec.getResult(st);
      parentPort.postMessage({ id, ok: true, text: cleanAsrText(res?.text || ''), status: statusPayload() });
      return;
    }

    parentPort.postMessage({ id, ok: false, error: 'unknown cmd' });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err?.message || 'worker error' });
  }
});
