/* global document, window, Worker, crossOriginIsolated */
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, PythonFileSystem, PythonStatTranslator } from '@poe-code/safe-fs/core';

const status = document.querySelector('#status');
const log = message => { status.textContent += `\n${message}`; };
window.results = [];
const script = await (await fetch('/documents.py')).text();
const font = new Uint8Array(await (await fetch('/font.ttf')).arrayBuffer());
for (const [profile, delay, rootMount] of [['memfs', 0, false], ['fuse', 0, true], ['fuse-delayed', 1, true]]) {
  const fs = createMemoryFuseFileSystem();
  for (const path of ['/work', '/tmp']) await mkdirFusePath(fs, path);
  await writeFuseFile(fs, '/work/documents.py', new TextEncoder().encode(script));
  await writeFuseFile(fs, '/work/font.ttf', font);
  const shared = new SharedArrayBuffer(1024 * 1024);
  const control = new Int32Array(shared, 0, 2), bytes = new Uint8Array(shared, 8);
  const handles = new Set(), operations = {}, metadata = new PythonStatTranslator();
  const service = new PythonFileSystem(new Proxy(fs, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if (typeof value !== 'function') return value;
    return async (...args) => {
      try {
        const result = await value.apply(target, args);
        if (key === 'open') handles.add(result);
        else if (key === 'create' || key === 'createAnonymous') handles.add(result.fh);
        return result;
      } finally { if (key === 'release') handles.delete(args[1]); }
    };
  } }), { cwd: '/work' });
  const worker = new Worker('/worker.mjs', { type: 'module' });
  const result = await new Promise(resolve => {
    const deadline = setTimeout(() => resolve({ profile, error: 'worker deadline 15 minutes' }), 900000);
    worker.onerror = error => { clearTimeout(deadline); resolve({ profile, error: error.message }); };
    worker.onmessage = async ({ data }) => {
      if (data.op === 'progress') { log(`${profile}: ${data.message}`); return; }
      if (data.op === 'done') { clearTimeout(deadline); resolve({ ...data, profile }); return; }
      const { op, args } = data;
      operations[op] = (operations[op] ?? 0) + 1;
      let value, code = 1;
      try {
        if (delay) await new Promise(done => setTimeout(done, delay));
        value = await service.dispatch({ op, args });
        if (['stat', 'lstat', 'fstat'].includes(op)) value = metadata.translate(value);
        if (value instanceof Uint8Array) value = Array.from(value);
      } catch (error) { code = 2; value = { code: error.code, message: error.message }; }
      const encoded = new TextEncoder().encode(JSON.stringify(value ?? null));
      if (encoded.length > bytes.length) { clearTimeout(deadline); resolve({ profile, error: 'RPC reply exceeds shared buffer' }); return; }
      bytes.set(encoded); Atomics.store(control, 1, encoded.length); Atomics.store(control, 0, code); Atomics.notify(control, 0);
    };
    worker.postMessage({ shared, rootMount, profile, script, font });
  });
  result.operations = operations; result.openHandles = handles.size;
  result.browser = navigator.userAgent; result.crossOriginIsolated = crossOriginIsolated;
  result.backendDelayMs = delay;
  result.canonicalArtifactChecks = [];
  if (profile !== 'memfs') {
    const candidates = [
      ...(result.artifacts ?? []).map(artifact => ({ ...artifact, path: `/work/${artifact.name}` })),
      ...(result.report?.workflows?.root_namespace?.artifacts ?? []).map(artifact => ({ ...artifact, name: artifact.path })),
    ];
    for (const artifact of candidates) {
      const actual = await readFuseFile(fs, artifact.path);
      const equal = actual.length === artifact.bytes.length && actual.every((value, index) => value === artifact.bytes[index]);
      result.canonicalArtifactChecks.push({ name: artifact.name, bytes: actual.length, equal });
      if (!equal) result.error = `canonical artifact mismatch: ${artifact.name}`;
    }
  }
  window.results.push(result);
  const captured = await fetch('/capture', { method: 'POST', body: JSON.stringify(result) });
  if (!captured.ok) throw new Error(`capture persistence failed: ${await captured.text()}`);
  worker.terminate();
  await service.close();
  log(`${profile}: ${JSON.stringify({ report: result.report, error: result.error, operations, openHandles: result.openHandles })}`);
}
window.finished = true;
log('All qualification profiles finished.');
