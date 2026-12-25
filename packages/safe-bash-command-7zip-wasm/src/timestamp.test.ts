import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createSevenZipCommand, preloadSevenZipWasm } from './index.js';

test('7-Zip restores the recorded archive timestamp when access time is omitted', async () => {
  await preloadSevenZipWasm(new URL('../dist/runtime/', import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    // Native 7-Zip 25.01: a.txt, mode 0751, mtime 2024-01-02 03:04:06 UTC.
    const archive = Buffer.from('N3q8ryccAAQI8sI2HAAAAAAAAABSAAAAAAAAAA1LLjkBABdtZXRhZGF0YSBjb250ZW50IMOp8J+YgAoAAQQGAAEJHAAHCwEAASEhAQAMGAAICgH+C8rMAAAFARkMAAAAAAAAAAAAAAAAEQ0AYQAuAHQAeAB0AAAAFAoBAABX4VgoPdoBFQYBACCA6YEAAA==', 'base64');
    await writeFuseFile(fs, '/archive.bin', archive);
    let stderr = '';
    const result = await createSevenZipCommand().execute({
      command: '7zz', args: ['x', '-y', '-oout', 'archive.bin'], fs, cwd: '/', env: { TZ: 'UTC' },
      stdin: toByteSource(''), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(result.exitCode, 0, stderr);
    const stat = await statFusePath(fs, '/out/a.txt');
    assert.equal(stat.mtimeNs, 1704164646000000000n);
    assert.equal(stat.mode, 0o100751);
    assert.deepEqual(await readFuseFile(fs, '/out/a.txt'), new TextEncoder().encode('metadata content é😀\n'));
  } finally { await fs.destroy(); }
});
