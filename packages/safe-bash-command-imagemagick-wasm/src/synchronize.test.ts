import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, FsError } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMontageCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const mode of ['success', 'failure', 'absent'] as const) {
  for (const [options, synchronize] of [
    [[], false], [['-synchronize'], true], [['+synchronize'], false],
    [['-synchronize', '+synchronize'], false], [['+synchronize', '-synchronize'], true],
  ] as const) {
    test(`native montage honors ${options.join(' ')} with ${mode} synchronization`, async () => {
      const fs = createMemoryFuseFileSystem();
      const before = new TextEncoder().encode('KEEP');
      await writeFuseFile(fs, '/sheet.ppm', before);
      const admissions: unknown[] = [], synced: boolean[] = [];
      const open = fs.open.bind(fs), fsync = fs.fsync!.bind(fs);
      fs.open = (ino, settings) => { admissions.push(settings?.synchronization); return open(ino, settings); };
      fs.fsync = (ino, fh, dataOnly, settings) => {
        synced.push(dataOnly);
        if (mode === 'failure') throw new FsError('EIO');
        return fsync(ino, fh, dataOnly, settings);
      };
      if (mode === 'absent') delete fs.fsync;
      let diagnostics = '';
      try {
        const result = await createMontageCommand().execute({ command: 'montage',
          args: [...options, 'xc:red', 'xc:blue', '-tile', '2x1', '-geometry', '+0+0', '-depth', '8', '/sheet.ppm'],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() {} }, stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, synchronize && mode !== 'success' ? 1 : 0, diagnostics);
        if (synchronize && mode === 'absent') {
          assert.notEqual(diagnostics, '');
          assert.deepEqual(admissions, []);
          assert.deepEqual(await readFuseFile(fs, '/sheet.ppm'), before);
        } else {
          assert.deepEqual(admissions, [synchronize ? 'all' : undefined]);
          assert.deepEqual(synced, synchronize ? [false] : []);
          assert.equal(Buffer.from(await readFuseFile(fs, '/sheet.ppm')).toString('hex'), '50360a3220310a3235350aff00000000ff');
          if (synchronize && mode === 'failure') assert.notEqual(diagnostics, '');
        }
      } finally { await fs.destroy(); }
    });
  }
}

test('montage parses synchronize as an option rather than a label operand', async () => {
  const fs = createMemoryFuseFileSystem();
  delete fs.fsync;
  let diagnostics = '';
  try {
    const result = await createMontageCommand().execute({ command: 'montage',
      args: ['-label', '-synchronize', 'xc:red', '-geometry', '+0+0', '/label.ppm'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} }, stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, diagnostics);
    assert.ok((await readFuseFile(fs, '/label.ppm')).length > 0);
  } finally { await fs.destroy(); }
});
