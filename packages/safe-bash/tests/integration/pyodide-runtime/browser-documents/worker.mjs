/* global self */
import { loadPyodide } from 'https://cdn.jsdelivr.net/pyodide/v314.0.6/full/pyodide.mjs';
import { mountPythonFileSystem } from '@poe-code/safe-fs/core';
import { pythonRuntimeRelocation, pythonTreeCleanup } from '../../../../../safe-bash-command-python/src/runtime-scripts.ts';
self.onmessage = async ({ data: workerData }) => {
const progress = message => self.postMessage({ op: 'progress', message });
try {
  const pyodide = await loadPyodide({ indexURL: 'https://cdn.jsdelivr.net/pyodide/v314.0.6/full/' });
  const indexBytes = await (await fetch('https://cdn.jsdelivr.net/pyodide/v314.0.6/full/pyodide-lock.json')).arrayBuffer();
  const indexSha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', indexBytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (pyodide.version !== '314.0.6') throw new Error(`Unexpected runtime ${pyodide.version}`);
  const stdout = [], stderr = [];
  pyodide.setStdout({ batched: text => stdout.push(text) });
  pyodide.setStderr({ batched: text => stderr.push(text) });
  progress(`runtime ${pyodide.version}; installing native index packages`);
  await pyodide.loadPackage(['micropip', 'lxml', 'pillow']);
  let pymupdfLoadFailure;
  try { await pyodide.loadPackage('pymupdf'); }
  catch (error) { pymupdfLoadFailure = String(error); }
  await pyodide.runPythonAsync(`import micropip\nawait micropip.install(['python-docx==1.2.0', 'openpyxl==3.1.5', 'XlsxWriter==3.2.9', 'pypdf==6.18.1', 'fpdf2==2.8.8', 'fonttools==4.65.0', 'defusedxml==0.7.1', 'et-xmlfile==2.0.0', 'typing-extensions==4.16.0'], deps=True)`);
  progress('packages installed; mounting filesystem');
  if (workerData.profile !== 'memfs') {
    const control = new Int32Array(workerData.shared, 0, 2);
    const bytes = new Uint8Array(workerData.shared, 8);
    const errno = JSON.parse(pyodide.runPython("__import__('json').dumps({name: value for name, value in vars(__import__('errno')).items() if name.startswith('E') and isinstance(value, int)})"));
    const request = (op, ...args) => {
        Atomics.store(control, 0, 0);
        self.postMessage({ op, args });
        Atomics.wait(control, 0, 0);
        const result = JSON.parse(new TextDecoder().decode(bytes.slice(0, Atomics.load(control, 1))));
        if (Atomics.load(control, 0) === 2) throw new pyodide.FS.ErrnoError(errno[result.code]);
        return result;
    };
    mountPythonFileSystem(pyodide.FS, {
      request,
      cwd: '/work', runtimeMount: '/.pyodide-runtime', maxTransferBytes: 65536, errno,
      synchronizationFlags: pyodide.runPython('__import__("os").O_SYNC | __import__("os").O_DSYNC'),
      runtimeModule: pyodide._module,
    });
    pyodide.globals.set('_safe_tree_cleanup', path => {
      const absolute = path.startsWith('/') ? path : `${pyodide.FS.cwd()}/${path}`;
      if (absolute === '/.pyodide-runtime' || absolute.startsWith('/.pyodide-runtime/')) return JSON.stringify({ supported: false });
      try {
        if (!request('rmtreeSupported', absolute)) return JSON.stringify({ supported: false });
        request('rmtree', absolute);
        return JSON.stringify({ supported: true });
      } catch (error) { return JSON.stringify({ supported: true, errno: error.errno ?? errno.EIO }); }
    });
    pyodide.runPython(pythonTreeCleanup);
  } else {
    pyodide.FS.mkdir('/work');
    pyodide.FS.writeFile('/work/documents.py', workerData.script);
    pyodide.FS.writeFile('/work/font.ttf', workerData.font);
  }
  if (workerData.rootMount) {
    // Pinned-runtime experiment: relocating sys.path alone reloads native
    // libraries under new names and leaves already-imported packages stale.
    const libraries = pyodide._module.LDSO.loadedLibsByName;
    for (const [name, library] of Object.entries(libraries)) {
      if (name.startsWith('/lib/')) libraries[`/.pyodide-runtime${name}`] = library;
    }
    pyodide.globals.set('_safe_runtime_mount', '/.pyodide-runtime');
    pyodide.runPython(pythonRuntimeRelocation);
  }
  pyodide.runPython(`import os\nos.environ['PROBE_ROOT']='/work'\nos.environ['PROBE_FONT']='/work/font.ttf'`);
  pyodide.globals.set('_probe_profile', workerData.profile);
  pyodide.runPython("os.environ['PROBE_PROFILE'] = _probe_profile");
  let failure;
  try { pyodide.runPython("import runpy; runpy.run_path('/work/documents.py', run_name='__main__')"); }
  catch (error) { failure = String(error); }
  let report, reportCollectionError;
  try { report = JSON.parse(pyodide.FS.readFile('/work/report.json', { encoding: 'utf8' })); }
  catch (error) { reportCollectionError = String(error); }
  const artifacts = [];
  function collect(path) {
    for (const name of pyodide.FS.readdir(path)) {
      if (name === '.' || name === '..' || name === 'documents.py' || name === 'font.ttf') continue;
      const next = `${path}/${name}`;
      const mode = pyodide.FS.lstat(next).mode;
      if (pyodide.FS.isLink(mode)) continue;
      if (pyodide.FS.isDir(mode)) collect(next);
      else {
        pyodide.globals.set('_artifact_path', next);
        const payload = pyodide.runPython('__import__("pathlib").Path(_artifact_path).read_bytes()');
        artifacts.push({ name: next.slice(6), bytes: [...payload.toJs()] });
        payload.destroy();
      }
    }
  }
  let artifactCollectionError;
  try { collect('/work'); }
  catch (error) { artifactCollectionError = String(error); }
  self.postMessage({ op: 'done', report, artifacts, error: failure, reportCollectionError, artifactCollectionError, stdout, stderr, pymupdfLoadFailure, indexSha256, version: pyodide.version, workerCrossOriginIsolated: self.crossOriginIsolated, python: pyodide.runPython('__import__("sys").version') });
} catch (error) { self.postMessage({ op: 'done', error: String(error), stack: error.stack }); }
};
