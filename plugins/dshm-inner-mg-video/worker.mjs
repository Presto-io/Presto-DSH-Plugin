import { parentPort, workerData } from 'node:worker_threads';
import { render } from './render.mjs';

const cancel = new AbortController();
parentPort.on('message', value => { if (value === 'stop') cancel.abort(); });
try {
  const { hashes, ...result } = await render({ ...workerData, signal: cancel.signal,
    onFrame: completed => parentPort.postMessage({ completed }) });
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ failure: String(error.message).slice(0, 400), cancelled: cancel.signal.aborted });
} finally {
  parentPort.close();
}
