import path from 'node:path';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { expect, it } from 'vitest';

it('initializes precompiled grammars only when used during Worker requests', async () => {
  const root = path.resolve('out/ts-ast-worker');
  const bundle = await build({
    entryPoints: [path.resolve(import.meta.dirname, '../dist/index.js')],
    bundle: true, platform: 'browser', conditions: ['workerd'], format: 'esm',
    loader: { '.wasm': 'copy' }, outdir: root, write: false, logLevel: 'silent'
  });
  const worker = new Miniflare({
    compatibilityDate: '2026-01-01', modulesRoot: root,
    modules: [
      { type: 'ESModule', path: path.join(root, 'worker.mjs'), contents: `
import './count.mjs';
import { parseCode, findMatches, rewriteCode } from './index.js';
export default { fetch() {
  const before = globalThis.instances;
  const results = ['python', 'rust', 'python', 'rust'].map(language => {
    const source = language === 'python' ? 'print(value)' : 'fn main() { print(value); }';
    const tree = parseCode(source, language);
    return { errors: tree.errors.length, matches: findMatches(tree, 'print($X)').length,
      rewritten: rewriteCode(tree, 'print($X)', 'log($X)'), instances: globalThis.instances };
  });
  return Response.json({before, results});
} };` },
      { type: 'ESModule', path: path.join(root, 'count.mjs'), contents: `
globalThis.instances = 0;
WebAssembly.Instance = new Proxy(WebAssembly.Instance, { construct(target, args) {
  globalThis.instances++;
  return Reflect.construct(target, args);
} });` },
      ...bundle.outputFiles.map(file => file.path.endsWith('.wasm')
        ? { type: 'CompiledWasm' as const, path: file.path, contents: file.contents }
        : { type: 'ESModule' as const, path: file.path, contents: file.text })
    ]
  });
  try {
    const response = await worker.dispatchFetch('http://localhost');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ before: 1, results: [
      { errors: 0, matches: 1, rewritten: 'log(value)', instances: 2 },
      { errors: 0, matches: 1, rewritten: 'fn main() { log(value); }', instances: 3 },
      { errors: 0, matches: 1, rewritten: 'log(value)', instances: 3 },
      { errors: 0, matches: 1, rewritten: 'fn main() { log(value); }', instances: 3 }
    ] });
    const repeated = await worker.dispatchFetch('http://localhost');
    expect(await repeated.json()).toMatchObject({ before: 3,
      results: Array.from({ length: 4 }, () => ({ instances: 3 })) });
  } finally {
    await worker.dispose();
  }
});
