import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { renderAt } from './scene.mjs';

const resolve = createRequire(import.meta.url).resolve;
function dependency(name, staging) {
  let entry;
  try { entry = resolve(name); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  return import(entry ? pathToFileURL(entry).href : staging);
}

export async function render({ out, from = 0, to = 180, signal, onFrame = () => {}, trustedScene, resolution = '1080p', audio = 'none' }) {
  if (![from, to].every(Number.isInteger) || from < 0 || to - from > 180 || from >= to || (!trustedScene && to > 180)) {
    throw new Error('Require a non-negative frame range of at most 180 frames');
  }
  signal?.throwIfAborted();
  if (!['1080p', '2160p'].includes(resolution)) throw new Error('Require 1080p or 2160p');
  if (audio !== 'none' && (audio !== 'sync-demo' || trustedScene || resolution !== '1080p' || from !== 0 || to !== 180)) {
    throw new Error('Sync demo requires the complete 1080p built-in sample');
  }
  const [width, height] = resolution === '2160p' ? [3840, 2160] : [1920, 1080];
  const fps = 60;
  const started = performance.now();
  const [{ default: initSkia }, { default: h264 }] = await Promise.all([
    dependency('canvaskit-wasm', './deps/skia/bin/canvaskit.js'),
    dependency('h264-mp4-encoder', './deps/h264/embuild/dist/h264-mp4-encoder.node.js'),
  ]);
  const skia = await initSkia();
  const canvas = skia.MakeCanvas(width, height);
  if (!canvas) throw new Error('Skia could not allocate a raster canvas');
  let encoder;
  let scene;
  let needsFinalize = false;
  const hashes = [];
  let peakRss = process.memoryUsage.rss();
  try {
    const ctx = canvas.getContext('2d');
    scene = await trustedScene?.({ canvas, skia, ctx });
    const draw = scene?.draw ?? renderAt;
    encoder = await h264.createH264MP4Encoder();
    Object.assign(encoder, { width, height, frameRate: fps, outputFilename: 'out.mp4', speed: 10 });
    encoder.initialize();
    needsFinalize = true;
    for (let frameIndex = from; frameIndex < to; frameIndex++) {
      signal?.throwIfAborted();
      draw({ ctx, width, height, frameIndex, seconds: frameIndex / fps });
      const pixels = ctx.getImageData(0, 0, width, height).data;
      hashes.push(createHash('sha256').update(pixels).digest('hex'));
      encoder.addFrameRgba(pixels);
      peakRss = Math.max(peakRss, process.memoryUsage.rss());
      onFrame(frameIndex + 1 - from);
      await new Promise(resolve => setImmediate(resolve));
    }
    signal?.throwIfAborted();
    needsFinalize = false;
    encoder.finalize();
    let bytes = encoder.FS.readFile('out.mp4');
    if (audio === 'sync-demo') {
      const { syncSample } = await import('./sync-sample.mjs');
      ({ bytes } = await syncSample(bytes, { signal }));
      await new Promise(resolve => setImmediate(resolve));
      signal?.throwIfAborted();
      peakRss = Math.max(peakRss, process.memoryUsage.rss());
    }
    await writeFile(out, bytes, { flag: 'wx' });
    const manifest = { width, height, fps, from, to, audio, frames: to - from, hashes, sampledPeakRssBytes: peakRss,
      bytes: bytes.length, elapsedMs: Math.round(performance.now() - started) };
    await writeFile(`${out}.json`, JSON.stringify(manifest, null, 2), { flag: 'wx' });
    return manifest;
  } finally {
    try {
      if (needsFinalize) encoder.finalize();
    } finally {
      try { encoder?.delete(); } finally {
        try { scene?.dispose?.(); } finally { canvas.dispose(); }
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [out, from = '0', to = '180', resolution = '1080p'] = process.argv.slice(2);
  if (!out) throw new Error('Usage: node render.mjs OUTPUT.mp4 [FROM TO_EXCLUSIVE [1080p|2160p]]');
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  const { hashes, ...report } = await render({ out, from: Number(from), to: Number(to), signal: controller.signal, resolution });
  console.log(JSON.stringify(report));
}
