import { writeFuseFile, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { chunks, run } from './helpers.js';

for (const [source, destination] of [
  ['/note.bz2', '/note'],
  ['/note.bz', '/note'],
  ['/pkg.tbz', '/pkg.tar'],
  ['/pkg.tbz2', '/pkg.tar'],
] as const) {
  test(`bzip2 and bunzip2 decompress ${source} to ${destination}`, async () => {
    const input = Buffer.from('archive contents\n');
    const encoded = await run('bzip2', ['-c'], chunks(input));
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    for (const command of ['bzip2', 'bunzip2']) {
      for (const keep of [true, false]) {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, source, encoded.stdout);
        const result = await run(command, [keep ? '-dk' : '-d', source], chunks(), { fs: fs });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        assert.equal(result.stdout.length, 0);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, destination)), input);
        if (keep) assert.deepEqual(Buffer.from(await readFuseFile(fs, source)), encoded.stdout);
        else await assert.rejects(statFusePath(fs, source), { code: 'ENOENT' });
      }
    }
  });

  test(`bzip2 preserves existing output and input for ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const encoded = await run('bzip2', ['-c'], chunks(Buffer.from('archive contents\n')));
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    await writeFuseFile(fs, source, encoded.stdout);
    const existing = Buffer.from('existing output');
    await writeFuseFile(fs, destination, existing);
    const result = await run('bzip2', ['-d', source], chunks(), { fs: fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EEXIST/);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, destination)), existing);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, source)), encoded.stdout);
  });
}
