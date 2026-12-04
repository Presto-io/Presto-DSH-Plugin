import { mkdtemp, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

export const name = 'dshm-inner-mg-video';
export const inject = ['tools'];

export function apply(ctx) {
  const jobs = new Map();
  const disposers = [];
  let active;
  let disposed = false;

  function tool(suffix, description, properties, execute, required = Object.keys(properties)) {
    disposers.push(ctx.tools.register({ name: `local_video_${suffix}`, description,
      parameters: { type: 'object', properties, required, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] }, execute }));
  }
  function owned(jobId, exec) {
    const job = jobs.get(jobId);
    if (!job || job.owner !== exec.agent?.id) throw new Error('Unknown local video job in this session');
    return job;
  }
  function stop(job) {
    if (job !== active || job.stopRequested) return;
    job.stopRequested = true;
    job.worker?.postMessage('stop');
  }
  ctx.on('dispose', async () => {
    disposed = true;
    if (active) { stop(active); await active.finished; }
    for (const dispose of disposers.reverse()) dispose();
  });

  tool('start', 'Render the built-in H.264 Canvas2D sample at 60 fps. Defaults to silent 1080p. Both resolutions support up to 180 frames; sync-demo audio requires full 1080p. End frame is exclusive.',
    { from: { type: 'integer', minimum: 0, maximum: 179 }, to: { type: 'integer', minimum: 1, maximum: 180 },
      resolution: { type: 'string', enum: ['1080p', '2160p'] }, audio: { type: 'string', enum: ['none', 'sync-demo'] } },
    async ({ from, to, resolution = '1080p', audio = 'none' }, exec) => {
      const owner = exec.agent?.id;
      if (disposed || !owner || exec.signal?.aborted || !process.env.DSHM_SANDBOX_HOME || process.platform !== 'openharmony') {
        throw new Error('An active HarmonyOS DSHM session is required');
      }
      if (![from, to].every(Number.isInteger) || from < 0 || to > 180 || from >= to) throw new Error('Use 0 <= from < to <= 180');
      if (!['1080p', '2160p'].includes(resolution)) throw new Error('Use resolution 1080p or 2160p');
      if (audio !== 'none' && (audio !== 'sync-demo' || resolution !== '1080p' || from !== 0 || to !== 180)) {
        throw new Error('Sync demo requires the complete 1080p built-in sample');
      }
      if (active) throw new Error('A local video job is already running');
      const job = { owner, started: Promise.withResolvers(), state: { state: 'starting', resolution, audio, total: to - from, completed: 0 } };
      active = job;
      job.finished = (async () => {
        let timeout;
        try {
          const root = await realpath(process.env.DSHM_SANDBOX_HOME);
          const dir = await mkdtemp(path.join(root, 'local-video-'));
          const jobId = path.basename(dir);
          if (jobs.size >= 32) jobs.delete(jobs.keys().next().value);
          jobs.set(jobId, job);
          job.state.jobId = jobId;
          if (job.stopRequested) { job.state.state = 'cancelled'; return; }
          const out = path.join(dir, 'video.mp4');
          const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { out, from, to, resolution, audio }, env: {} });
          job.worker = worker;
          job.state.state = 'running';
          const exitCode = await new Promise(resolve => {
            worker.on('message', message => {
              if (message.completed) job.state.completed = message.completed;
              if (message.result) job.result = { ...message.result, out };
              if (message.failure) { job.failure = message.failure; job.cancelled = message.cancelled; }
            });
            worker.once('error', error => { job.failure = String(error.message).slice(0, 400); });
            worker.once('exit', resolve);
            const timeoutSeconds = resolution === '2160p' ? 240 : 120;
            timeout = setTimeout(() => { job.failure = `Worker exceeded ${timeoutSeconds} s`; void worker.terminate(); }, timeoutSeconds * 1000);
            job.started.resolve(job.state);
          });
          if (exitCode === 0 && job.result) Object.assign(job.state, { state: 'done', ...job.result });
          else if (job.cancelled) job.state.state = 'cancelled';
          else Object.assign(job.state, { state: 'failed', reason: job.failure || `Worker exited (${exitCode})` });
        } catch (error) {
          Object.assign(job.state, { state: 'failed', reason: String(error.message).slice(0, 400) });
        } finally {
          clearTimeout(timeout);
          job.started.resolve(job.state);
          active = undefined;
        }
      })();
      return { ...await job.started.promise };
    }, ['from', 'to']);

  tool('status', 'Read progress or result of your local video job.', { jobId: { type: 'string' } },
    async ({ jobId }, exec) => ({ ...owned(jobId, exec).state }));
  tool('stop', 'Request cancellation of your local video job.', { jobId: { type: 'string' } }, async ({ jobId }, exec) => {
    const job = owned(jobId, exec);
    stop(job);
    return { ...job.state, stopRequested: job.stopRequested === true };
  });
}
