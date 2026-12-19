import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, FsError } from '@poe-code/safe-fs/core';
import { Shell } from '../src/shell/index.js';
import { imagemagickCommands } from '../src/commands/imagemagick/index.js';

for (const [options, mode, synchronize] of [
  ['+synchronize -synchronize', 'success', true],
  ['-synchronize', 'failure', true],
  ['-synchronize', 'absent', true],
  ['-synchronize +synchronize', 'absent', false],
  ['', 'absent', false],
] as const) {
  test(`bundled montage ${options} honors ${mode} synchronization`, async () => {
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
    const shell = new Shell({ fs, cwd: '/' }).use(imagemagickCommands());
    try {
      const result = await shell.exec(`montage ${options} xc:red xc:blue -tile 2x1 -geometry +0+0 -depth 8 /sheet.ppm`);
      assert.equal(result.exitCode, synchronize && mode !== 'success' ? 1 : 0, result.stderr);
      assert.equal(result.stdout, '');
      if (synchronize && mode === 'absent') {
        assert.notEqual(result.stderr, '');
        assert.deepEqual(admissions, []);
        assert.deepEqual(await readFuseFile(fs, '/sheet.ppm'), before);
      } else {
        assert.deepEqual(admissions, [synchronize ? 'all' : undefined]);
        assert.deepEqual(synced, synchronize ? [false] : []);
        assert.equal(Buffer.from(await readFuseFile(fs, '/sheet.ppm')).toString('hex'), '50360a3220310a3235350aff00000000ff');
        if (mode === 'failure') assert.notEqual(result.stderr, '');
        else assert.equal(result.stderr, '');
      }
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
