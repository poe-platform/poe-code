import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, dirname, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(files: Record<string, string>, source: string, options?: NodeCommandsOptions, entry = '/app/main.cjs') {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    for (const [filename, content] of Object.entries({ ...files, [entry]: source })) {
      await mkdirFusePath(fs, dirname(filename), { recursive: true });
      await writeFuseFile(fs, filename, new TextEncoder().encode(content));
    }
    const result = await createNodeCommand(options).execute({
      command: 'node', args: [entry], fs, cwd: '/app', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    let saved: string | undefined;
    try { saved = new TextDecoder().decode(await readFuseFile(fs, '/app/result')); } catch { /* Optional output. */ }
    return { ...result, stdout, stderr, saved };
  } finally { await fs.destroy(); }
}

// Node 22 CommonJS resolution: exact file, .js, .json, package main, directory index.
test('require resolves file extensions and directory entries without changing explicit-file behavior', async () => {
  const result = await run({
    '/app/helper.js': 'module.exports = 21;',
    '/app/data.json': '{"value":2}',
    '/app/exact': 'module.exports = "exact";',
    '/app/exact.js': 'throw new Error("wrong precedence");',
    '/app/folder/index.js': 'module.exports = "index";',
    '/app/pkg/package.json': '{"main":"lib/start"}',
    '/app/pkg/lib/start.js': 'module.exports = require("../../helper") * 2;',
    '/app/fallback/package.json': '{"main":"missing"}',
    '/app/fallback/index.json': '{"value":"fallback"}',
  }, `
    const value = [require('./helper'), require('./helper.js'), require('./data').value,
      require('./exact'), require('./folder'), require('./pkg'), require('./fallback').value].join(' ');
    require('fs').writeFileSync('/app/result', value);
    console.log(value);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '21 21 2 exact index 42 fallback\n');
  assert.equal(result.saved, result.stdout.trim());
});

test('require searches ancestor node_modules and shares the resolved cache across loaders', async () => {
  const result = await run({
    '/app/node_modules/example/package.json': '{"main":"lib"}',
    '/app/node_modules/example/lib/index.js': 'module.exports = {value: ++globalThis.loads};',
    '/app/node_modules/@scope/data/index.json': '{"value":"scoped"}',
    '/app/sub/child.cjs': 'module.exports = require("example");',
  }, `
    globalThis.loads = 0;
    const id = require.resolve('example');
    console.log(id, require.resolve('node:fs'), require.resolve('fs'));
    const first = require('example');
    console.log(first === require('./sub/child.cjs'), first === require(id), require.cache[id].loaded);
    delete require.cache[id];
    console.log(require('example').value, require('@scope/data').value);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '/app/node_modules/example/lib/index.js node:fs fs\ntrue true true\n2 scoped\n');
});

test('CommonJS cycles use partial exports and failed modules are removed from the cache', async () => {
  const result = await run({
    '/app/a.js': 'exports.value="a"; exports.peer=require("./b").value;',
    '/app/b.js': 'exports.value=require("./a").value+"b";',
    '/app/retry.js': 'if (!globalThis.retried) { globalThis.retried=true; throw new Error("retry"); } module.exports=42;',
  }, `
    console.log(require('./a').peer);
    try { require('./retry'); } catch {}
    console.log(Object.hasOwn(require.cache, require.resolve('./retry')), require('./retry'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ab\nfalse 42\n');
});

test('package exports and imports choose require conditions, patterns and self references', async () => {
  const result = await run({
    '/app/package.json': JSON.stringify({ name: 'app', exports: { './self': './self.cjs' }, imports: { '#value': { require: './self.cjs', import: './esm.mjs' }, '#dep': 'dep', '#feature/*': './features/*.cjs' } }),
    '/app/self.cjs': 'module.exports = "self";',
    '/app/features/one.cjs': 'module.exports = "feature";',
    '/app/node_modules/dep/package.json': JSON.stringify({ exports: { '.': { node: { require: './require.cjs', import: './import.mjs' } }, './feature/*': './features/*.json', './private': null } }),
    '/app/node_modules/dep/require.cjs': 'module.exports = "require";',
    '/app/node_modules/dep/features/one.json': '{"value":"pattern"}',
    '/app/node_modules/dep/private.js': 'module.exports = "private";',
  }, `
    console.log(require('#value'), require('app/self'), require('#dep'), require('#feature/one'), require('dep/feature/one').value);
    for (const name of ['dep/private', 'dep/require.cjs', '#missing']) {
      try { require(name); } catch (error) { console.log(error.code); }
    }
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'self self require feature pattern\nERR_PACKAGE_PATH_NOT_EXPORTED\nERR_PACKAGE_PATH_NOT_EXPORTED\nERR_PACKAGE_IMPORT_NOT_DEFINED\n');
});

test('ES module package scope selects imports and exports while CommonJS .js imports keep their format', async () => {
  const result = await run({
    '/app/package.json': '{"type":"module","imports":{"#value":"./value.js"}}',
    '/app/value.js': 'export default "esm";',
    '/app/node_modules/dep/package.json': '{"type":"module","exports":{"import":"./index.js","require":"./index.cjs"}}',
    '/app/node_modules/dep/index.js': 'export default "import";',
    '/app/node_modules/dep/index.cjs': 'module.exports = "require";',
    '/app/common/package.json': '{"type":"commonjs"}',
    '/app/common/index.js': 'module.exports = {value:"commonjs"};',
  }, `
    import value from '#value';
    import dep from 'dep';
    import common from './common/index.js';
    import {createRequire} from 'node:module';
    console.log(value, dep, common.value, createRequire('/app/main.js')('dep'));
    try { createRequire('/app/main.js')('./value.js'); } catch (error) { console.log(error.code); }
  `, undefined, '/app/main.js');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'esm import commonjs require\nERR_REQUIRE_ESM\n');
});

test('ES module imports require exact files and reject directory imports', async () => {
  const result = await run({
    '/app/value.mjs': 'export default 42;',
    '/app/folder/index.js': 'module.exports = 1;',
  }, `
    for (const name of ['./value', './folder']) {
      try { await import(name); } catch (error) { console.log(error.code); }
    }
    console.log((await import('./value.mjs')).default);
  `, undefined, '/app/main.mjs');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ERR_MODULE_NOT_FOUND\nERR_UNSUPPORTED_DIR_IMPORT\n42\n');
});

test('package targets cannot escape their package and missing virtual modules never reach the host', async () => {
  const result = await run({
    '/app/node_modules/escape/package.json': '{"exports":"../secret.cjs"}',
    '/app/node_modules/nested/package.json': '{"exports":"./node_modules/secret.cjs"}',
  }, `
    for (const name of ['escape', 'nested', './missing', 'worker_threads', 'typescript']) {
      try { require(name); } catch (error) { console.log(error.code); }
    }
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ERR_INVALID_PACKAGE_TARGET\nERR_INVALID_PACKAGE_TARGET\nMODULE_NOT_FOUND\nMODULE_NOT_FOUND\nMODULE_NOT_FOUND\n');
});

test('package metadata and resolution probes retain sticky source and operation budgets', async () => {
  const source = `try { require('./pkg'); } catch {}`;
  const metadata = await run({ '/app/pkg/package.json': JSON.stringify({ main: 'index', padding: 'x'.repeat(1024) }) }, source, { limits: { sourceBytes: 512 } });
  assert.equal(metadata.exitCode, 1);
  assert.match(metadata.stderr, /source limit exceeded/);
  const probes = await run({}, `try { require('missing'); } catch {}`, { limits: { operations: 3 } });
  assert.equal(probes.exitCode, 1);
  assert.match(probes.stderr, /operations limit exceeded/);
});

test('resolution does not execute modules and caches entry cycles and configured libraries', async () => {
  const result = await run({
    '/app/child.js': `module.exports = require('./main.cjs');`,
    '/app/unused.js': `throw new Error('resolve must not execute');`,
  }, `
    exports.value = 42;
    console.log(require.resolve('./unused'), require('./child') === module.exports);
    console.log(require.cache[__filename] === module, require.main === module);
    const id = require.resolve('selected');
    console.log(require(id) === require('selected'), require.cache[id].loaded);
  `, { libraries: [{ selected: async () => ({ source: 'module.exports={value:1};', names: ['value'] }) }] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '/app/unused.js true\ntrue true\ntrue true\n');
});

test('untyped imports distinguish CommonJS from ESM without executing modules during detection', async () => {
  const result = await run({
    '/app/esm': 'export default 42;',
    '/app/common.js': '#!/usr/bin/env node\nmodule.exports = ++globalThis.loads;',
  }, `
    globalThis.loads = 0;
    console.log((await import('./esm')).default);
    console.log((await import('./common.js')).default, require('./common.js'), globalThis.loads);
  `, undefined, '/app/main.mjs');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '42\n1 1 1\n');
});

test('package maps preserve condition order, array fallback and malformed-config errors', async () => {
  const result = await run({
    '/app/package.json': '{"imports":{"#fs":"node:fs","#loop":"#loop"}}',
    '/app/node_modules/fallback/package.json': '{"exports":[42,{"browser":"./missing.js"},"./index.cjs"]}',
    '/app/node_modules/fallback/index.cjs': 'module.exports = "fallback";',
    '/app/node_modules/ordered/package.json': '{"exports":{"default":"./index.cjs","require":"./missing.js"}}',
    '/app/node_modules/ordered/index.cjs': 'module.exports = "default";',
    '/app/node_modules/bad/package.json': '{',
    '/app/node_modules/mixed/package.json': '{"exports":{".":"./index.js","require":"./index.js"}}',
  }, `
    console.log(require('#fs') === require('fs'), require('fallback'), require('ordered'));
    for (const name of ['bad', 'mixed', '#loop']) {
      try { require(name); } catch (error) { console.log(error.code); }
    }
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'true fallback default\nERR_INVALID_PACKAGE_CONFIG\nERR_INVALID_PACKAGE_CONFIG\nERR_PACKAGE_IMPORT_NOT_DEFINED\n');
});
