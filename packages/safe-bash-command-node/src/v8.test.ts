import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deserialize } from 'node:v8';
import fixtures from './fixtures/v8-node22.json' with { type: 'json' };
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options: NodeCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('v8 serialization roundtrips BigInt, Maps and shared circular values through virtual files', async () => {
  const result = await run(`
    import v8, {serialize, deserialize} from 'node:v8';
    const a = require('assert/strict'), fs = require('fs');
    a.equal(v8, require('v8')); a.equal(serialize, v8.serialize);
    a.equal(process.getBuiltinModule('node:v8'), v8);
    const value = {n:12n, m:new Map([['a',1]])};
    const x = deserialize(serialize(value));
    console.log(x.n === 12n && x.m.get('a') === 1);
    value.self = value; value.m.set(value, new Set([value]));
    const bytes = serialize(value); a.ok(Buffer.isBuffer(bytes));
    fs.writeFileSync('/snapshot', bytes);
    const copy = deserialize(fs.readFileSync('/snapshot'));
    a.equal(copy.self, copy); a.ok(copy.m.get(copy).has(copy));
    a.notEqual(copy, value);
    // Neighboring structured clone and binary filesystem behavior remain intact.
    const control = structuredClone(value);
    a.equal(control.n, 12n); a.equal(control.self, control); a.equal(control.m.get('a'), 1);
    a.equal(typeof v8.setFlagsFromString, 'undefined');
    a.equal(typeof process.binding, 'undefined');
    a.equal(serialize.constructor('return typeof __host')(), 'undefined');
    console.log('virtual snapshot and clone');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'true\nvirtual snapshot and clone\n');
});

test('v8 reads recorded Node 22 buffers and produces buffers the independent Node deserializer accepts', async () => {
  const result = await run(`
    const {serialize,deserialize} = require('v8'), a = require('assert/strict');
    for (const {source,hex} of ${JSON.stringify(fixtures.cases)}) {
      const expected = eval(source), bytes = Buffer.from(hex,'hex');
      a.deepEqual(deserialize(bytes), expected);
      a.deepEqual(deserialize(new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)), expected);
      a.deepEqual(deserialize(serialize(expected)), expected);
      console.log(serialize(expected).toString('hex'));
    }
    a.equal({}.polluted, undefined);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, fixtures.cases.length);
  for (const [index, entry] of fixtures.cases.entries()) {
    const actual = deserialize(Buffer.from(lines[index]!, 'hex')), expected = deserialize(Buffer.from(entry.hex, 'hex'));
    // Node 22's deepStrictEqual considers two invalid dates unequal.
    if (expected instanceof Date && Number.isNaN(expected.getTime())) {
      assert.ok(actual instanceof Date && Number.isNaN(actual.getTime()));
    } else assert.deepEqual(actual, expected, entry.source);
  }
});

test('v8 rejects unsupported values and malformed buffers without poisoning subsequent calls', async () => {
  const result = await run(`
    const {serialize,deserialize} = require('v8'), a = require('assert/strict');
    for (const value of [()=>{},Symbol(),new WeakMap(),new WeakSet(),Promise.resolve(1)]) a.throws(()=>serialize(value));
    for (const value of [undefined,null,1,'bytes',{},[]]) a.throws(()=>deserialize(value), {code:'ERR_INVALID_ARG_TYPE'});
    for (const hex of ['', 'ff', 'ff10', 'ff0f', 'ff0f5e00', 'ff0f42ffffffff0f', 'ff0f22ffffffff7f',
      'ff0f5c7f00','ff0f5c030100','ff0f630100','ff0f6f7b01','ff0f6100400001','ff0f3b3a02']) {
      a.throws(()=>deserialize(Buffer.from(hex,'hex')));
    }
    const bytes=serialize({n:12n,m:new Map([['a',1]])});
    for(let i=0;i<bytes.length;i++) a.throws(()=>deserialize(bytes.subarray(0,i)));
    a.equal(deserialize(serialize(12n)),12n);
    console.log('recovered');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'recovered\n');
});

test('v8 guest allocation and execution retain heap, CPU and output limits', async () => {
  for (const [source, limits] of [
    [`const v=require('v8');console.log(v.serialize('x'.repeat(256)).toString('hex'));`, {outputBytes:64}],
    [`const v=require('v8');while(true) v.deserialize(v.serialize({n:12n}));`, {cpuTimeMs:50}],
    [`const v=require('v8'),values=[];while(true) values.push(v.serialize(new Uint8Array(1024*1024)));`, {memoryBytes:8*1024*1024}],
  ] as const) {
    const result = await run(source, {limits});
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /limit|budget|memory|interrupted/i);
  }
});
