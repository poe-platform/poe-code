import { onTestFinished } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-platform/safe-fs/fs/memory';
import { dirname, mkdirFusePath, writeFuseFile } from '@poe-platform/safe-fs/runtime-core';

export async function fileSystem(files: Record<string, Uint8Array> = { '/work/file': new Uint8Array() }) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, bytes] of Object.entries(files)) {
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await writeFuseFile(fs, path, bytes);
  }
  return fs;
}
