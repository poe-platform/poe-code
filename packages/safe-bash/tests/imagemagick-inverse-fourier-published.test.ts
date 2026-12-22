import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { Shell } from '../src/shell/index.js';
import { imagemagickCommands } from '../src/commands/imagemagick/index.js';

for (const [command, option] of [['magick', '-ift'], ['convert', '+ift']]) {
  test(`bundled ${command} ${option} reconstructs a shifted impulse`, async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: '/' }).use(imagemagickCommands());
    try {
      for (let part = 0; part < 2; part++) {
        const samples = Buffer.alloc(16 * 4);
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
          const angle = -2 * Math.PI * (x + y) / 4;
          const value = option === '-ift' ? part === 0 ? 0.5 / 16 : 0.5 + Math.atan2(Math.sin(angle), Math.cos(angle)) / (2 * Math.PI)
            : 0.5 / 16 * (part === 0 ? Math.cos(angle) : Math.sin(angle));
          samples.writeFloatLE(value, ((3 - y) * 4 + x) * 4);
        }
        await writeFuseFile(fs, `/${part}.pfm`, Buffer.concat([Buffer.from('Pf\n4 4\n-1.0\n'), samples]));
      }
      const result = await shell.exec(`${command} /0.pfm /1.pfm ${option} -define quantum:format=floating-point -depth 32 -endian MSB gray:/out.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      const output = Buffer.from(await readFuseFile(fs, '/out.raw'));
      assert.equal(output.length, 64);
      for (let i = 0; i < 16; i++) assert.ok(Math.abs(output.readFloatBE(i * 4) - (i === 5 ? 0.5 : 0)) < 1e-8, `sample ${i}`);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
