import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import * as plugin from './index.mjs';

const full = process.env.LOCAL_VIDEO_FULL_TEST === '1';

test('isolated Cordis plugin renders a real MP4 and cancels another job', { timeout: full ? 120_000 : 20_000 }, async context => {
  const original = process.env.DSHM_SANDBOX_HOME;
  const temporary = await mkdtemp(path.join(original, 'local-video-test-'));
  process.env.DSHM_SANDBOX_HOME = temporary;
  const require = createRequire(path.join(process.env.DSH_CORE_CHECKOUT || path.join(process.env.DSHM_HOME, '../cores/0.2.3-alpha.3+dshm.15'), 'package.json'));
  const load = part => import(pathToFileURL(require.resolve(`@deepseek-ai/${part}`)).href);
  const [{ Context }, { ToolsService }, registry] = await Promise.all([load('cordis'), load('dsh-tools'), load('dsh-tool-registry-native')]);
  const ctx = new Context();
  ctx.provide('systemPrompt', { tools: () => () => {} });
  await ctx.plugin(ToolsService);
  await ctx.plugin(registry);
  const fiber = ctx.plugin(plugin);
  context.after(async () => { await fiber.dispose(); process.env.DSHM_SANDBOX_HOME = original; await rm(temporary, { recursive: true }); });
  await fiber;
  const exec = { agent: { id: 'fixture' }, signal: new AbortController().signal };
  const call = (suffix, args, scope = exec) => ctx.tools.get(`local_video_${suffix}`).execute(args, scope);
  async function result(jobId) {
    for (let attempt = 0; attempt < (full ? 1800 : 100); attempt++) {
      const state = await call('status', { jobId });
      if (['done', 'cancelled', 'failed'].includes(state.state)) return state;
      await wait(50);
    }
    assert.fail('Local video job timed out');
  }
  const frames = full ? 180 : 3;
  const started = await call('start', { from: 0, to: frames });
  assert.equal(started.state, 'running', started.reason);
  await assert.rejects(call('status', { jobId: started.jobId }, { agent: { id: 'other' } }), /Unknown local video job/);
  const done = await result(started.jobId);
  assert.equal(done.state, 'done', done.reason);
  assert.equal(done.completed, frames);
  assert.equal((await readFile(done.out)).toString('ascii', 4, 8), 'ftyp');
  if (full) {
    const { stdout } = await promisify(execFile)(process.execPath,
      [new URL('./verify.mjs', import.meta.url).pathname, done.out, '0', String(frames)]);
    assert.equal(JSON.parse(stdout).decodedFrames, frames);
    context.diagnostic(stdout.trim());
  }
  const second = await call('start', { from: 0, to: 180 });
  assert.equal(second.state, 'running', second.reason);
  assert.equal((await call('stop', { jobId: second.jobId })).stopRequested, true);
  const stopped = await result(second.jobId);
  assert.equal(stopped.state, 'cancelled', stopped.reason);
  await fiber.dispose();
  assert.equal(ctx.tools.get('local_video_start'), undefined);
});
