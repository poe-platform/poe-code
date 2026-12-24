import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Volume } from 'memfs';
import { evalSyncGit } from './index.js';

interface Entry { path: string; kind: string; mode: number; data: string }

function fixture(t: TestContext, change: (entries: Entry[]) => Entry[]) {
  const fs = Volume.fromJSON({ '/repo/a': 'old', '/repo/b': 'old' });
  let executions = 0;
  t.mock.method(WebAssembly, 'Instance', function () {
    const buffer = new ArrayBuffer(32768);
    let length = 0;
    return { exports: {
      memory: { buffer },
      git_alloc: () => 0,
      git_execute(_ptr: number, size: number) {
        executions++;
        const request = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 0, size)));
        const bytes = new TextEncoder().encode(JSON.stringify({
          exitCode: 0, stdout: 'ok\n', stderr: '', entries: change(request.entries),
        }));
        new Uint8Array(buffer, 16384, bytes.length).set(bytes);
        length = bytes.length;
        return 16384;
      },
      git_output_len: () => length,
      git_free() {},
    } };
  });
  const inspect = (path: string) => {
    if (!fs.existsSync(path)) return undefined;
    const stat = fs.statSync(path);
    return stat.isDirectory()
      ? { type: 'directory' as const, mode: stat.mode, children: fs.readdirSync(path).map(name => ({ name })) }
      : { type: 'file' as const, mode: stat.mode };
  };
  const read = (path: string) => fs.existsSync(path) ? fs.readFileSync(path) as Buffer : undefined;
  return { fs, inspect, read, executions: () => executions };
}

for (const operation of ['write', 'remove', 'mkdir'] as const) {
  for (const failure of ['refuse', 'throw'] as const) {
    for (const failAt of [1, 2]) {
      test(`sync ${operation} declines before effects when callback would ${failure} on call ${failAt}`, t => {
        const f = fixture(t, entries => operation === 'write'
          ? entries.map(entry => entry.kind === 'file' ? { ...entry, data: '6e6577' } : entry)
          : operation === 'remove' ? entries.filter(entry => entry.kind !== 'file')
          : [...entries, ...['x', 'y'].map(name => ({ path: `/repo/${name}`, kind: 'directory', mode: 0o755, data: '' }))]);
        const before = f.fs.toJSON();
        let calls = 0;
        const mutate = (effect: () => void) => {
          if (++calls === failAt) {
            if (failure === 'throw') throw new Error('publication failed');
            return false;
          }
          effect();
          return true;
        };
        const result = evalSyncGit(undefined, ['reset', '--hard'], '/repo', f.inspect, f.read, undefined,
          (path, bytes) => mutate(() => { f.fs.writeFileSync(path, bytes); }),
          path => mutate(() => { f.fs.mkdirSync(path); }),
          path => mutate(() => { f.fs.unlinkSync(path); }));
        assert.equal(f.executions(), 1, 'exercise the engine result');
        assert.equal(result, undefined);
        assert.deepEqual(f.fs.toJSON(), before, 'fallback preserves the original filesystem');
        assert.equal(calls, 0, 'decline before calling fallible publication callbacks');
      });
    }
  }
}

test('sync evaluation returns successful unchanged results without publication', t => {
  const f = fixture(t, entries => entries);
  const refuse = () => assert.fail('unchanged results need no publication');
  assert.equal(evalSyncGit(undefined, ['status'], '/repo', f.inspect, f.read, undefined, refuse, refuse, refuse), 'ok\n');
  assert.equal(f.executions(), 1);
});

test('sync evaluation declines mutations when publication callbacks are unavailable', t => {
  const f = fixture(t, entries => entries);
  assert.equal(evalSyncGit(undefined, ['reset', '--hard'], '/repo', f.inspect, f.read), undefined);
  assert.equal(f.executions(), 0);
});

test('sync evaluation accepts Git mode normalization without publication', t => {
  const f = fixture(t, entries => entries.map(entry => entry.kind === 'file'
    ? { ...entry, mode: 0o100644 } : entry));
  f.fs.chmodSync('/repo/a', 0o444);
  const refuse = () => assert.fail('mode normalization needs no publication');
  assert.equal(evalSyncGit(undefined, ['hash-object', 'a'], '/repo', f.inspect, f.read, undefined, refuse, refuse, refuse), 'ok\n');
  assert.equal(f.fs.statSync('/repo/a').mode & 0o777, 0o444);
});

test('sync evaluation still declines an executable-bit change', t => {
  const f = fixture(t, entries => entries.map(entry => entry.kind === 'file'
    ? { ...entry, mode: 0o100755 } : entry));
  const refuse = () => assert.fail('fallback must precede publication');
  assert.equal(evalSyncGit(undefined, ['reset', '--hard'], '/repo', f.inspect, f.read, undefined, refuse, refuse, refuse), undefined);
  assert.equal(f.fs.statSync('/repo/a').mode & 0o111, 0);
});
