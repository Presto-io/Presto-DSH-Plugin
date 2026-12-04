import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import * as plugin from './index.mjs';

async function probe() {
  const net = await import('node:net');
  const { spawn } = await import('node:child_process');
  const connect = await new Promise(resolve => {
    const socket = net.connect(9222, '127.0.0.1');
    socket.setTimeout(1500, () => { socket.destroy(); resolve('timeout'); });
    socket.once('connect', () => { socket.destroy(); resolve('connected'); });
    socket.once('error', error => resolve(error.code));
  });
  let launch;
  try {
    const child = spawn(process.execPath, ['-v']);
    launch = await new Promise(resolve => {
      child.once('spawn', () => resolve('started'));
      child.once('error', error => resolve(error.code));
    });
  } catch (error) { launch = error.code; }
  return { connect, launch };
}

assert.equal(process.permission?.has('net'), false);
assert.equal(process.permission?.has('child'), false);
const denied = { connect: 'ERR_ACCESS_DENIED', launch: 'ERR_ACCESS_DENIED' };
const main = await probe();
assert.deepEqual(main, denied);
const probeWorker = new Worker(`(${probe})().then(async value => {
  (await import('node:worker_threads')).parentPort.postMessage(value);
});`, { eval: true, env: {} });
const worker = await new Promise((resolve, reject) => {
  probeWorker.once('message', resolve);
  probeWorker.once('error', reject);
});
assert.deepEqual(worker, denied);
console.log(JSON.stringify({ main, worker }));

const resolution = process.argv[2] ?? '1080p';
assert.ok(['1080p', '2160p'].includes(resolution));
const frames = resolution === '2160p' ? 60 : 180;
const audio = process.argv[3] ?? 'none';
assert.ok(['none', 'sync-demo'].includes(audio));

process.env.DSHM_SANDBOX_HOME = await mkdtemp(path.resolve('no-haitai-'));
const requireCore = createRequire(path.join(process.env.DSH_CORE_CHECKOUT, 'package.json'));
const load = part => import(pathToFileURL(requireCore.resolve(`@deepseek-ai/${part}`)).href);
const [{ Context }, { ToolsService }, registry] = await Promise.all([
  load('cordis'), load('dsh-tools'), load('dsh-tool-registry-native'),
]);
const ctx = new Context();
ctx.provide('systemPrompt', { tools: () => () => {} });
await ctx.plugin(ToolsService);
await ctx.plugin(registry);
const fiber = ctx.plugin(plugin);
await fiber;
try {
  const exec = { agent: { id: 'no-haitai-proof' } };
  const call = (action, args) => ctx.tools.get(`local_video_${action}`).execute(args, exec);
  await assert.rejects(call('start', { from: 0, to: 61, resolution: '2160p' }), /limited to 60 frames/);
  await assert.rejects(call('start', { from: 0, to: 60, audio: 'sync-demo' }), /complete 1080p/);
  const initial = await call('start', { from: 0, to: frames, ...(resolution === '2160p' ? { resolution } : {}), ...(audio !== 'none' ? { audio } : {}) });
  assert.equal(initial.state, 'running', initial.reason);
  const deadline = performance.now() + 105_000;
  let status = initial;
  while (status.state === 'running' && performance.now() < deadline) {
    await wait(250);
    status = await call('status', { jobId: initial.jobId });
  }
  assert.equal(status.state, 'done', status.reason);
  assert.equal(status.completed, frames);
  assert.equal(status.resolution, resolution);
  assert.equal(status.audio, audio);
  console.log(JSON.stringify(status));
  process.argv = [process.execPath, 'verify.mjs', status.out, '0', String(frames), 'markers', '-', resolution];
  await import('./verify.mjs');
} finally {
  await fiber.dispose();
}
