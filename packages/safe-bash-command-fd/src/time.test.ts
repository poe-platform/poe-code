import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile, setattrFusePath, type FuseFileSystem } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand } from './index.js';

async function search(fs: FuseFileSystem, flag: string, time: string) {
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({
    command: 'fd', args: ['-I', flag, time], cwd: '/input', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// fd 10.2.0 uses humantime 2.1.0: concatenated integer/unit pairs,
// case-sensitive M (months), and optional whitespace between components.
for (const [duration, milliseconds] of [
  ['1h30m', 5_400_000], ['2h 37min', 9_420_000],
  [' 1 hr\t30 mins\n', 5_400_000], ['1 0sec', 10_000],
  ['1year2months3weeks4days5hours6minutes7seconds8millis', 38_995_999_008],
  ['1M', 2_630_016_000], ['1m', 60_000],
  ['500000nanos500usec', 1], ['500nsec500ns999us', 1],
  ['1msec2ms3secs4s', 7_003], ['1hrs2h', 10_800_000],
  ['1y2month3w4day', 38_977_632_000],
] as const) test(`time filters accept ${JSON.stringify(duration)}`, async t => {
  const now = 1_700_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/input');
  for (const [name, offset] of [['old', -1], ['boundary', 0], ['new', 1]] as const) {
    await writeFuseFile(fs, '/input/' + name, new Uint8Array());
    await setattrFusePath(fs, '/input/' + name, { mtimeNs: BigInt(now - milliseconds + offset) * 1_000_000n });
  }
  for (const [flag, stdout] of [['--changed-before', 'old\n'], ['--changed-within', 'new\n']]) {
    assert.deepEqual(await search(fs, flag!, duration), { exitCode: 0, stdout, stderr: '' });
  }
});

for (const time of ['@', '@garbage', '@ ', '@1.5', '@1e3', '@0x10', '@+','@-','@ 1', '@1 ',
  '1h30', '1h-30m', '1.5h', '1h30m!', '1H', '18446744073709551616s', '9'.repeat(400) + 'h']) {
  test(`invalid time ${JSON.stringify(time)} fails before filesystem access`, async t => {
    const core = createMemoryFuseFileSystem(); t.after(() => core.destroy());
    let calls = 0;
    const fs = new Proxy(core, { get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== 'function') return value;
      return () => { calls++; assert.fail('invalid times must not access the filesystem'); };
    } });
    for (const flag of ['--changed-before', '--changed-within']) {
      assert.deepEqual(await search(fs, flag, time), { exitCode: 2, stdout: '', stderr: `fd: invalid time '${time}'\n` });
    }
    assert.equal(calls, 0);
  });
}

for (const time of ['@0', '@+0', '@-0', '1970-01-01T00:00:00Z', '1970-01-01T01:00:00+01:00', '@-1']) {
  test(`absolute time ${time} preserves strict boundaries`, async t => {
    const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
    await mkdirFusePath(fs, '/input');
    const boundary = time === '@-1' ? -1_000_000_000n : 0n;
    for (const [name, offset] of [['old', -1n], ['boundary', 0n], ['new', 1n]] as const) {
      await writeFuseFile(fs, '/input/' + name, new Uint8Array());
      await setattrFusePath(fs, '/input/' + name, { mtimeNs: boundary + offset });
    }
    for (const [flag, stdout] of [['--changed-before', 'old\n'], ['--changed-within', 'new\n']]) {
      assert.deepEqual(await search(fs, flag!, time), { exitCode: 0, stdout, stderr: '' });
    }
  });
}
