import { loadPyodide as load } from 'pyodide';

export async function loadPyodide(options) {
  const runtime = await load(options);
  globalThis.fetch = () => { throw new Error('TIFF qualification must stay offline'); };
  return runtime;
}
