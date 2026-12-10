import { parentPort, workerData } from 'node:worker_threads';
import { runPythonWorker } from '../../../src/commands/python/worker.ts';

const runtimeURL = process.env.SAFE_BASH_PYODIDE_RUNTIME_URL
  ?? new URL('./node_modules/pyodide/pyodide.mjs', import.meta.url).href;
const { loadPyodide } = await import(runtimeURL);
let runtime;
await runPythonWorker({
  loadRuntime: async configuration => {
    runtime = await loadPyodide({ ...configuration, indexURL: new URL('.', runtimeURL).pathname });
    return runtime;
  },
  start: {
    shared: workerData.shared,
    invocation: { args: ['-c', workerData.script ?? "import runpy; runpy.run_path('/work/ordinary.py', run_name='__main__')"], cwd: '/work', env: {} },
    runtimeMount: '/.pyodide-runtime', maxTransferBytes: 65536,
  },
  postMessage(message) {
    if (message.type === 'ready') return;
    if (message.type === 'exit') {
      parentPort.postMessage({ op: 'done', exitCode: message.exitCode, version: runtime.version,
        assertions: ['open', 'pathlib', 'os', 'zipfile', 'seek/tell', 'tempfile', 'imports', 'read-after-write', 'retained-after-rename'] });
    } else parentPort.postMessage(message);
  },
});
