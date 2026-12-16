import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './commands/node/index.js';

async function run(args: readonly string[]) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args, fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    await assert.rejects(statFusePath(fs, '/unexpected'), { code: 'ENOENT' });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Recorded Node 22.22.0 statuses and public process values. Engine stack frames
// and executable paths vary; assert the diagnostic's semantic content below.
test('bad Node options fail with status nine before guest side effects', async () => {
  for (const args of [['--nonsense', '-e', `require('fs').writeFileSync('/unexpected','bad')`], ['-e'], ['--input-type=bad', '-e', '1'], ['-c', '-e', '1']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 9, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^node: /);
  }
});

test('process exit codes validate on assignment, retain signed values and wrap at process exit', async () => {
  for (const [value, displayed, status] of [
    ['undefined', 'undefined undefined', 0], ['null', 'undefined undefined', 0],
    ['-1', 'number -1', 255], ['256', 'number 256', 0], ['"7"', 'number 7', 7],
    ['2147483648', 'number -2147483648', 0], ['4294967297', 'number 1', 1],
  ] as const) {
    const result = await run(['-e', `process.exitCode=${value};console.log(typeof process.exitCode,process.exitCode);`]);
    assert.deepEqual(result, { exitCode: status, stdout: displayed + '\n', stderr: '' }, value);
  }
  const result = await run(['-e', `
    console.log(process.exitCode);
    for (const value of [3.5, NaN, Infinity, '', 'bad', true, {}, 1n]) {
      try { process.exitCode = value; console.log('accepted'); }
      catch (error) { console.log(error.name, error.code); }
    }
    console.log(process.exitCode);
  `]);
  assert.deepEqual(result, { exitCode: 0, stdout: 'undefined\n' + 'RangeError ERR_OUT_OF_RANGE\n'.repeat(3) + 'TypeError ERR_INVALID_ARG_TYPE\n'.repeat(5) + 'undefined\n', stderr: '' });
});

test('explicit exit uses validated codes and abandons following effects', async () => {
  for (const [value, status] of [['-1', 255], ['256', 0], ['"7"', 7]] as const) {
    const result = await run(['-e', `process.exit(${value});require('fs').writeFileSync('/unexpected','bad');`]);
    assert.deepEqual(result, { exitCode: status, stdout: '', stderr: '' });
  }
  const result = await run(['-e', `try {process.exit('bad')} catch(e) {console.log(e.code)}`]);
  assert.deepEqual(result, { exitCode: 0, stdout: 'ERR_INVALID_ARG_TYPE\n', stderr: '' });
});

test('unsettled module await exits thirteen and honors an explicit exit code', async () => {
  for (const [assignment, status] of [['', 13], ['process.exitCode=7;', 7], ['process.exitCode=0;', 0]] as const) {
    const result = await run(['--input-type=module', '-e', `${assignment}process.on('exit',c=>console.log('exit',c));await new Promise(()=>{});require('fs').writeFileSync('/unexpected','bad');`]);
    assert.equal(result.exitCode, status, result.stderr);
    assert.equal(result.stdout, `exit ${status}\n`);
    assert.match(result.stderr, /Warning: Detected unsettled top-level await/);
  }
  for (const args of [['-e', 'new Promise(()=>{})'], ['--input-type=commonjs', '-e', 'new Promise(()=>{})']]) {
    assert.deepEqual(await run(args), { exitCode: 0, stdout: '', stderr: '' });
  }
  const settled = await run(['--input-type=module', '-e', `await Promise.resolve();console.log('settled');`]);
  assert.deepEqual(settled, { exitCode: 0, stdout: 'settled\n', stderr: '' });
});

test('uncaught errors and thrown values use readable Node diagnostics', async () => {
  for (const source of [
    `throw new TypeError('broken')`, `setImmediate(()=>{throw new TypeError('broken')})`,
    `Promise.reject(new TypeError('broken'))`,
  ]) {
    const result = await run(['-e', source]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /TypeError: broken/);
    assert.match(result.stderr, /\bat /);
    assert.doesNotMatch(result.stderr, /^node: |"message"|"stack"/);
  }
  for (const [source, expected] of [
    [`throw {a:1}`, '{ a: 1 }'], [`throw 42n`, '42n'], [`throw undefined`, 'undefined'],
    [`const a={};a.self=a;throw a`, '[Circular *1]'],
    [`throw Object.freeze(new TypeError('frozen'))`, 'TypeError: frozen'],
    [`throw {get secret(){require('fs').writeFileSync('/unexpected','bad')},[require('util').inspect.custom](){require('fs').writeFileSync('/unexpected','bad')}}`, 'secret: [Getter]'],
  ]) {
    const result = await run(['-e', source!]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(expected!), result.stderr);
    assert.doesNotMatch(result.stderr, /^node: /);
  }
});

test('rejected module evaluation reports its thrown value without classifying it as an unhandled promise', async () => {
  const result = await run(['--input-type=module', '-e', `
    setTimeout(()=>require('fs').writeFileSync('/unexpected','bad'),1);
    await Promise.reject(42);
  `]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '42\n\nNode.js v22.0.0\n');
});
