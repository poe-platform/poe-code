import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createPythonJspiAssets } from "./jspi-assets.js";

const engine = (globalThis as any).WebAssembly;
const empty = new Uint8Array([0,97,115,109,1,0,0,0]);

test('hash-only native modules compile on first use and reject unapproved bytes and modules', async () => {
  const main = new engine.Module(empty);
  const entry = {sha256:createHash('sha256').update(empty).digest('hex')};
  const assets = createPythonJspiAssets({main,stdlib:new Uint8Array(),modules:[entry]});
  entry.sha256 = '0'.repeat(64);
  const changed = empty.slice(); changed[7] = 1;
  assert.throws(() => new assets.WebAssembly.Module(changed), /Unapproved/);
  const module = new assets.WebAssembly.Module(empty);
  assert.notEqual(module, main);
  assert.equal(await assets.WebAssembly.compile(empty.slice()), module);
  assert.equal((await assets.WebAssembly.instantiate(empty, {})).module, module);
  assert.ok(await assets.WebAssembly.instantiate(module, {}) instanceof engine.Instance);
  await assert.rejects(assets.WebAssembly.instantiate(new engine.Module(empty), {}), /Unapproved/);
});

test('deferred compilation uses the authenticated snapshot of shared guest memory', t => {
  const NativeModule = engine.Module;
  const main = new NativeModule(empty);
  const shared = new Uint8Array(new SharedArrayBuffer(empty.length));
  shared.set(empty);
  function compile(bytes: Uint8Array) {
    assert.notEqual(bytes.buffer, shared.buffer);
    shared[7] = 1;
    return new NativeModule(bytes);
  }
  compile.prototype = NativeModule.prototype;
  const compiler = t.mock.method(engine, 'Module', compile);
  const assets = createPythonJspiAssets({main,stdlib:new Uint8Array(),modules:[{sha256:createHash('sha256').update(empty).digest('hex')}]});
  assert.equal(compiler.mock.callCount(), 0);
  const module = new assets.WebAssembly.Module(shared);
  assert.ok(module instanceof NativeModule);
  assert.equal(compiler.mock.callCount(), 1);
  assert.equal(new assets.WebAssembly.Module(empty), module);
  assert.equal(compiler.mock.callCount(), 1);
  assert.throws(() => new assets.WebAssembly.Module(shared), /Unapproved/);
});

test('a bundled module can be identified by its build-time SHA-256 without duplicate byte assets', async () => {
  const module = new engine.Module(empty);
  const entry = {module,sha256:createHash('sha256').update(empty).digest('hex')};
  const assets = createPythonJspiAssets({main:module,stdlib:new Uint8Array(),modules:[entry]});
  entry.sha256 = '0'.repeat(64);
  assert.equal(await assets.WebAssembly.compile(empty.slice()),module);
  const backing = new Uint8Array(empty.length+4);backing.set(empty,2);
  assert.equal(new assets.WebAssembly.Module(new DataView(backing.buffer,2,empty.length)),module);
  const changed=empty.slice();changed[7]=1;
  assert.throws(()=>new assets.WebAssembly.Module(changed),/Unapproved/);
  await assert.rejects(assets.WebAssembly.instantiate(changed,{}),/Unapproved/);
});

for (const sha256 of ['', '0'.repeat(63), 'g'.repeat(64)]) test('rejects invalid bundled Wasm SHA-256 '+sha256, () => {
  const module=new engine.Module(empty);
  assert.throws(()=>createPythonJspiAssets({main:module,stdlib:new Uint8Array(),modules:[{module,sha256}]}),/SHA-256/);
});

test('static asset adapter matches complete bytes, never just length or guest URLs', async () => {
  const module = new engine.Module(empty);
  const assets = createPythonJspiAssets({main:module, stdlib:new Uint8Array([0,255,42]), modules:[{bytes:empty,module}]});
  assert.equal(new assets.WebAssembly.Module(empty),module);
  assert.equal(await assets.WebAssembly.compile(empty.slice()),module);
  const changed = empty.slice(); changed[7] = 1;
  assert.throws(() => new assets.WebAssembly.Module(changed), /Unapproved/);
  await assert.rejects(assets.WebAssembly.compile(changed), /Unapproved/);
  await assert.rejects(assets.fetch('https://other.invalid/python_stdlib.zip'), /Unapproved/);
  const response = await assets.fetch(assets.location + 'python_stdlib.zip');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),new Uint8Array([0,255,42]));
  const main = await assets.fetch(assets.location + 'pyodide.asm.wasm');
  assert.equal((await assets.WebAssembly.instantiateStreaming(main,{})).module,module);
  await assert.rejects(assets.WebAssembly.instantiateStreaming(new Response(empty),{}), /Unapproved/);
});

test('asset registry owns its admitted bytes and does not patch globals', async () => {
  const module = new engine.Module(empty);
  const bytes = empty.slice();
  const stdlib = new Uint8Array([42]);
  const options = {main:module,stdlib,modules:[{bytes,module}]};
  const assets = createPythonJspiAssets(options);
  options.main = new engine.Module(empty);
  bytes[0] = 255;
  stdlib[0] = 255;
  assert.equal((globalThis as any).WebAssembly,engine);
  assert.equal(new assets.WebAssembly.Module(empty),module);
  assert.equal(new Uint8Array(await (await assets.fetch(assets.location+'python_stdlib.zip')).arrayBuffer())[0],42);
  const response = await assets.fetch(assets.location+'pyodide.asm.wasm');
  assert.equal((await assets.WebAssembly.instantiateStreaming(response,{})).module,module);
});
