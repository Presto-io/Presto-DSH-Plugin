import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const [file, fromText = '0', toText = '180', mode = 'markers', preview = '-', resolution = '1080p', codec = 'h264'] = process.argv.slice(2);
if (!file) throw new Error('Usage: node verify.mjs INPUT.mp4 [FROM TO_EXCLUSIVE [markers|frames [PREVIEW.png|- [1080p|2160p [h264|hevc]]]]]');
assert.ok(['1080p', '2160p'].includes(resolution));
assert.ok(['h264', 'hevc'].includes(codec));
const [width, height] = resolution === '2160p' ? [3840, 2160] : [1920, 1080];
const from = Number(fromText), to = Number(toText);
assert.ok(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to - from <= 180 && from < to);
assert.ok(mode === 'frames' || (mode === 'markers' && to <= 180));
const require = createRequire(import.meta.url);
let ffmpegEntry;
try { ffmpegEntry = require.resolve('@ffmpeg/core'); } catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  ffmpegEntry = fileURLToPath(new URL('./deps/ffmpeg/dist/umd/ffmpeg-core.js', import.meta.url));
}
const { default: createCore } = await import(pathToFileURL(ffmpegEntry).href);
globalThis.self ??= { location: { href: import.meta.url } };
const core = await createCore({ wasmBinary: await readFile(join(dirname(ffmpegEntry), 'ffmpeg-core.wasm')) });
const messages = [];
core.setLogger(({ message }) => messages.push(message));
core.FS.writeFile('input.mp4', await readFile(file));
const probeStatus = core.ffprobe('-v', 'error', '-select_streams', 'v:0', '-show_entries',
  'stream=codec_name,width,height,avg_frame_rate,nb_frames,duration', '-of', 'json', 'input.mp4', '-o', 'probe.json');
assert.ok([0, -1].includes(probeStatus) && core.FS.analyzePath('probe.json').exists, messages.join('\n'));
const { streams: [stream] } = JSON.parse(new TextDecoder().decode(core.FS.readFile('probe.json')));
assert.equal(stream.codec_name, codec);
assert.equal(stream.width, width);
assert.equal(stream.height, height);
assert.equal(stream.avg_frame_rate, '60/1');
assert.equal(Number(stream.nb_frames), to - from);
assert.ok(Math.abs(Number(stream.duration) - (to - from) / 60) < 0.001);
core.reset();
let distinctDecodedPreviews;
if (mode === 'markers') {
  assert.equal(core.exec('-v', 'error', '-xerror', '-i', 'input.mp4', '-an', '-vf', 'crop=256:32:0:0,scale=8:1:flags=neighbor',
    '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'markers.raw'), 0, messages.join('\n'));
  const markers = core.FS.readFile('markers.raw');
  assert.equal(markers.length, (to - from) * 8 * 3);
  for (let index = from; index < to; index++) {
    let decoded = 0;
    for (let bit = 0; bit < 8; bit++) {
      const value = markers[((index - from) * 8 + bit) * 3];
      assert.ok(value <= 32 || value >= 223, `Unreadable marker at frame ${index}`);
      if (value >= 223) decoded |= 1 << bit;
    }
    assert.equal(decoded, index);
  }
} else {
  assert.equal(core.exec('-v', 'error', '-xerror', '-i', 'input.mp4', '-an', '-vf', 'scale=160:90',
    '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'frames.raw'), 0, messages.join('\n'));
  const frames = core.FS.readFile('frames.raw');
  const stride = 160 * 90 * 3;
  assert.equal(frames.length, (to - from) * stride);
  const hashes = new Set();
  for (let offset = 0; offset < frames.length; offset += stride) {
    hashes.add(createHash('sha256').update(frames.subarray(offset, offset + stride)).digest('hex'));
  }
  distinctDecodedPreviews = hashes.size;
  if (preview !== '-') {
    core.reset();
    const midpoint = Math.floor((to - from) / 2);
    assert.equal(core.exec('-v', 'error', '-xerror', '-i', 'input.mp4', '-an', '-vf',
      `select=eq(n\\,${midpoint}),scale=960:540`, '-frames:v', '1', '-threads', '1', 'preview.png'), 0, messages.join('\n'));
    await writeFile(preview, core.FS.readFile('preview.png'), { flag: 'wx' });
  }
}
core.reset();
assert.equal(core.exec('-v', 'error', '-xerror', '-i', 'input.mp4', '-an', '-frames:v', '1',
  '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'first.rgb'), 0, messages.join('\n'));
const first = core.FS.readFile('first.rgb');
assert.equal(first.length, width * height * 3);
console.log(JSON.stringify({ decodedFrames: to - from, distinctDecodedPreviews, globalFrameRange: [from, to],
  firstDecodedRgbSha256: createHash('sha256').update(first).digest('hex'), ...stream }));
