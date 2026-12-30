import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./test-native.mjs', import.meta.url), 'utf8')
  .split('\n').filter(line => !line.startsWith('import ')).join('\n')
  .replaceAll('import.meta.url', JSON.stringify('file:///repo/packages/safe-bash-rust/scripts/test-native.mjs'));

async function run(failure = null) {
  const calls = [], removed = [], output = [], live = new Set();
  const targets = Array.from({length: 70}, (_, i) => ({name: `regression_${i}`, kind: ['test']}));
  let peak = 0;
  const context = {
    path, createInterface, fileURLToPath: value => new URL(value).pathname,
    resolveCargoTargetDirectory: () => '/repo/out/rust',
    unlinkSync: file => {removed.push(file); live.delete(file);},
    process: {env: {CI: 'true'}, stdout: {write: text => output.push(text)}, stderr: {write: text => output.push(text)},
      exit: status => {throw new Error(`exit ${status}`);}},
    spawnSync(command, args, options) {
      calls.push({command, args, options});
      assert.equal(args[0], 'metadata');
      return {status: 0, stdout: JSON.stringify({packages: [
        {id: 'other', manifest_path: '/repo/packages/other/Cargo.toml', targets: [{name: 'unrelated', kind: ['test']}]},
        {id: 'safe-bash-rust', manifest_path: '/repo/packages/safe-bash-rust/Cargo.toml', targets},
      ]})};
    },
    spawn(command, args, options) {
      calls.push({command, args, options});
      const names = args.flatMap((arg, i) => arg === '--test' ? [args[i + 1]] : []);
      assert.equal(live.size, 0, 'previous batch executables must be removed before compiling more');
      const artifacts = names.map(name => {
        const executable = `/repo/out/rust/debug/deps/${name}-abc`;
        live.add(executable);
        return {reason: 'compiler-artifact', package_id: 'safe-bash-rust', profile: {test: true}, executable};
      });
      peak = Math.max(peak, live.size);
      artifacts.push({reason: 'compiler-artifact', package_id: 'dependency', profile: {test: false}, executable: '/repo/out/rust/debug/build/dependency'});
      artifacts.push({reason: 'build-script-executed', package_id: 'dependency', linked_libs: [], linked_paths: [], cfgs: [], env: [], out_dir: '/repo/out/rust/debug/build/dependency'});
      const stdout = artifacts.map(value => JSON.stringify(value)).join('\n') + '\n' +
        JSON.stringify({reason: 'compiler-message', message: {rendered: 'compiler diagnostic\n'}}) + '\n' +
        '{"reason":"domain-output","value":1}\n' +
        'test result: observed\n';
      const child = new EventEmitter();
      child.stdout = Readable.from([stdout]);
      setImmediate(() => {
        assert.match(output.join(''), /test result: observed/, 'test output is visible before the process finishes');
        child.emit('close', failure === 'test' && names.length ? 101 : 0, failure === 'signal' && names.length ? 'SIGTERM' : null);
      });
      return child;
    },
  };
  let error;
  try {await vm.runInNewContext(`(async () => {${source}})()`, context);} catch (caught) {error = caught;}
  return {calls, removed, output: output.join(''), peak, error};
}

test('runs every Cargo integration target in bounded batches, plus unit and doc tests', async () => {
  const result = await run();
  assert.ifError(result.error);
  const targets = result.calls.flatMap(({args}) => args.flatMap((arg, i) => arg === '--test' ? [args[i + 1]] : []));
  assert.deepEqual(targets, Array.from({length: 70}, (_, i) => `regression_${i}`));
  assert.ok(result.peak <= 8);
  assert.equal(result.removed.length, 70);
  assert.ok(result.calls.some(({args}) => args.includes('--lib')));
  assert.ok(result.calls.at(-1).args.includes('--doc'));
  assert.ok(result.calls.every(({options}) => options.env.CARGO_INCREMENTAL === '0'));
  assert.ok(result.calls.every(({options}) => options.env.RUST_TEST_THREADS === '1'));
  assert.match(result.output, /compiler diagnostic/);
  assert.match(result.output, /test result: observed/);
  assert.ok(result.output.includes('{"reason":"domain-output","value":1}'));
  assert.ok(!result.output.includes('compiler-artifact'));
  assert.ok(!result.output.includes('build-script-executed'));
});

for (const failure of ['test', 'signal']) test(`cleans completed executables and stops on ${failure} failure`, async () => {
  const result = await run(failure);
  assert.ok(result.error);
  assert.equal(result.calls.length, 3, 'metadata, unit tests, first integration batch');
  assert.equal(result.removed.length, 8);
  assert.ok(!result.removed.some(file => file.includes('dependency')));
  assert.match(result.error.message, failure === 'test' ? /101/ : /SIGTERM/);
});
