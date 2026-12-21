import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createFontconfigCommands, preloadFontconfigWasm } from './index.js';

test('fc-list discovers only fonts supplied by the virtual filesystem', async () => {
  await preloadFontconfigWasm(new URL('../dist/runtime/', import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/fonts', { recursive: true });
    await writeFuseFile(fs, '/fonts.conf', new TextEncoder().encode(
      '<fontconfig><dir>/fonts</dir><cachedir>/cache</cachedir></fontconfig>'));
    const commands = createFontconfigCommands();
    assert.deepEqual(commands.map(c => c.name).sort(),
      ['fc-cache', 'fc-list', 'fc-match', 'fc-pattern', 'fc-query', 'fc-scan']);
    const list = commands.find(c => c.name === 'fc-list')!;
    async function families() {
      let stdout = '', stderr = '';
      const result = await list.execute({
        command: list.name, args: ['--format', '%{family}'], fs, cwd: '/',
        env: { FONTCONFIG_FILE: '/fonts.conf' }, stdin: toByteSource(''),
        signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      return stdout;
    }
    assert.equal(await families(), '');
    await writeFuseFile(fs, '/fonts/custom.ttf', readFileSync(
      new URL('../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf', import.meta.url)));
    assert.equal(await families(), 'DejaVu Sans');
  } finally { await fs.destroy(); }
});
