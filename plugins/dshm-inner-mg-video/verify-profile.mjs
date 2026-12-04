import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const profile = await realpath(process.argv[2]);
const mode = process.argv[3] ?? '4k';
assert.ok(['4k', 'aac'].includes(mode));
const job = mode === 'aac'
  ? { from: 0, to: 180, resolution: '1080p', audio: 'sync-demo' }
  : { from: 0, to: 180, resolution: '2160p', audio: 'none' };
const installAnchor = path.join(process.env.DSH_CORE_CHECKOUT, 'package.json');
const require = createRequire(installAnchor);
const load = part => import(pathToFileURL(require.resolve(`@deepseek-ai/${part}`)).href);
const [{ boot, loadProfileDirectory, readBundlePatches }, { ToolsService }, registry] = await Promise.all([
  load('dsh-app-boot'), load('dsh-tools'), load('dsh-tool-registry-native'),
]);
const name = 'dshm-inner-mg-video';
const selected = loadProfileDirectory('dsh', profile, installAnchor, { userLayer: false });
assert.deepEqual(selected.skippedBundles, []);
assert.equal(selected.layers.length, 1);
assert.equal(selected.layers[0].packageName, name);
assert.equal(await realpath(selected.layers[0].packageDir), await realpath(path.join(profile, 'node_modules', name)));
const config = path.join(profile, 'fixture.yml');
await writeFile(config, '[]\n', { flag: 'wx' });
process.env.DSHM_SANDBOX_HOME = path.join(profile, 'output');
await mkdir(process.env.DSHM_SANDBOX_HOME, { mode: 0o700 });
const ctx = await boot('dsh', config, readBundlePatches('dsh', selected, selected), async root => {
  root.provide('systemPrompt', { tools: () => () => {} });
  await root.plugin(ToolsService);
  await root.plugin(registry);
}, pathToFileURL(path.join(profile, 'package.json')).href);
try {
  const scope = { agent: { id: 'isolated-profile' } };
  const call = (suffix, args) => ctx.tools.get(`local_video_${suffix}`).execute(args, scope);
  const start = await call('start', job);
  assert.equal(start.state, 'running', start.reason);
  let status = start;
  const deadline = performance.now() + (mode === '4k' ? 245_000 : 125_000);
  while (status.state === 'running' && performance.now() < deadline) {
    await wait(250);
    status = await call('status', { jobId: start.jobId });
  }
  assert.equal(status.state, 'done', status.reason);
  assert.equal(status.audio, job.audio);
  assert.equal(status.completed, job.to);
  console.log(JSON.stringify({ bundle: name, ...status }));
  const packageDir = selected.layers[0].packageDir;
  process.argv = [process.execPath, 'verify.mjs', status.out, '0', String(job.to), 'markers', '-', job.resolution];
  await import(pathToFileURL(path.join(packageDir, 'verify.mjs')).href);
  if (mode === 'aac') {
    const { syncSample } = await import(pathToFileURL(path.join(packageDir, 'sync-sample.mjs')).href);
    const { report } = await syncSample(await readFile(status.out), { verify: true, alreadyMuxed: true });
    console.log(JSON.stringify(report));
  }
} finally {
  await ctx.fiber.dispose();
}
