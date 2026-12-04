import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function syncSample(input, { verify = false, alreadyMuxed = false, signal } = {}) {
assert.ok(input.byteLength <= 16 * 1024 * 1024, 'Input exceeds short-sample limit');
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
core.setLogger(({ message }) => { if (messages.length < 100) messages.push(message); });
function run(...args) {
  messages.length = 0;
  core.reset();
  assert.equal(core.exec('-v', 'error', '-xerror', ...args), 0, messages.join('\n'));
}
function probe(name, ...args) {
  messages.length = 0;
  core.reset();
  const status = core.ffprobe('-v', 'error', ...args, '-of', 'json', 'mux.mp4', '-o', name);
  assert.ok([0, -1].includes(status) && core.FS.analyzePath(name).exists, messages.join('\n'));
  return JSON.parse(new TextDecoder().decode(core.FS.readFile(name)));
}

const rate = 48_000, fps = 60, seconds = 3;
const cueFrames = [32, 96, 160];
const sampleCount = seconds * rate;
const pulseSamples = Math.round(0.065 * rate);
if (alreadyMuxed) {
  core.FS.writeFile('mux.mp4', input);
} else {
const pcm = Buffer.alloc(sampleCount * 4);
for (const [cue, frame] of cueFrames.entries()) {
  const start = frame * rate / fps;
  for (let index = 0; index < pulseSamples; index++) {
    const envelope = Math.min(1, index / 96, (pulseSamples - index) / 240);
    const sample = Math.round(16000 * envelope * Math.sin(2 * Math.PI * (660 + cue * 220) * index / rate));
    pcm.writeInt16LE(sample, (start + index) * 4);
    pcm.writeInt16LE(sample, (start + index) * 4 + 2);
  }
}
signal?.throwIfAborted();
core.FS.writeFile('input.mp4', input);
core.FS.writeFile('track.pcm', pcm);
run('-i', 'input.mp4', '-f', 's16le', '-ar', String(rate), '-ac', '2', '-i', 'track.pcm',
  '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', 'mux.mp4');
}
if (!verify) return { bytes: core.FS.readFile('mux.mp4') };
const { streams } = probe('streams.json', '-show_entries',
  'stream=codec_type,codec_name,start_time,duration,width,height,avg_frame_rate,nb_frames,sample_rate,channels');
assert.equal(streams.length, 2);
const video = streams.find(stream => stream.codec_type === 'video');
const audio = streams.find(stream => stream.codec_type === 'audio');
assert.equal(video.codec_name, 'h264');
assert.equal(audio.codec_name, 'aac');
assert.equal(Number(audio.sample_rate), rate);
assert.equal(audio.channels, 2);
assert.equal(Number(video.nb_frames), seconds * fps);
assert.equal(video.avg_frame_rate, '60/1');
for (const stream of [video, audio]) {
  assert.equal(Number(stream.start_time), 0);
  assert.ok(Math.abs(Number(stream.duration) - seconds) < 1 / fps);
}
const { frames } = probe('video-times.json', '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time');
assert.equal(frames.length, seconds * fps);
run('-i', 'mux.mp4', '-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 's16le', 'decoded.pcm');
const decoded = Buffer.from(core.FS.readFile('decoded.pcm'));
assert.ok(decoded.length >= sampleCount * 4 && decoded.length - sampleCount * 4 <= 1024 * 4, 'Unexpected AAC padding');
const onsets = [];
for (let index = 0, quiet = rate; index < decoded.length / 4; index++) {
  if (Math.abs(decoded.readInt16LE(index * 4)) < 3000) { quiet++; continue; }
  if (quiet >= rate / 10) onsets.push(index);
  quiet = 0;
}
assert.equal(onsets.length, cueFrames.length);
const cues = cueFrames.map((frame, index) => {
  const picture = Number(frames[frame].best_effort_timestamp_time);
  const sound = onsets[index] / rate;
  assert.ok(Math.abs(picture - frame / fps) < 0.00001);
  assert.ok(Math.abs(picture - sound) < 1 / fps, `Audio cue ${index} exceeds one video frame`);
  return { frame, picture, sound, deltaMs: Number(((sound - picture) * 1000).toFixed(3)) };
});
return { bytes: core.FS.readFile('mux.mp4'), report: { video, audio, cues } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) throw new Error('Usage: node sync-sample.mjs INPUT.mp4 OUTPUT.mp4|--verify');
  assert.ok((await stat(input)).size <= 16 * 1024 * 1024, 'Input exceeds short-sample limit');
  const { bytes, report } = await syncSample(await readFile(input), { verify: true, alreadyMuxed: output === '--verify' });
  if (output !== '--verify') await writeFile(output, bytes, { flag: 'wx' });
  console.log(JSON.stringify(report));
}
