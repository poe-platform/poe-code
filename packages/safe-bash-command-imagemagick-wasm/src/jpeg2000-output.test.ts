import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Ordinary 17x11 RGBA PNG, kept in memory for all output routing checks.
const input = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABEAAAALCAYAAACZIGYHAAAACXBIWXMAAAPoAAAD6AG1e1JrAAADAklEQVR4nAH3Agj9AAEJAwEOMkoSG1uRIyiE2DQ1rR9FQtZmVk//rWdcKPR4aVE7iXZ6gpqDo8mrkMwQvJ31V82qHp7et0fl78RwLAHRmXMSAN7CuiPr6wE0+BRIRQU9j1YSZtZnH48deCy4ZIk54auaRgryq1MzObxgXIDNbYXH3nquDu+H11UBlACcEqEp4yOuUio0ALt7cUXIpLhW1c3/Z+L2RnjvH42J/EjUmglxG6sWmmK8I8OpzTDs8N49FTfvSj5+AVdnxRJkkAwjcblTNH7imkWLC+FWAJg0KGelXW94soa2ib+v/ZrM2ESr2QGLvOYq0s3zUxneAHxg7w2lpwEazu4SJ/c1IzQgfDRBScNFTnIKVlubUWdoxJh4AHXt34mCFiaajz9tq5xotLypkfvNtrpC3sPjie/QDNAB3TUXEupeXiP3h6U0BLDsRRHZM1YeAnpnKyvBeDhUCIlFfU+aAFKmlqtfz928bPgkzXkha96GSrLvk3P5AaCcQBKtxYcjuu7ONMcXFUXUQFxW4WmjZ+6S6nj7uzGJCOR4mhUNv6siNga8AC9fTc08iJTeSbHb71baIgFjA2kScCywI31V9zSKfj5Fl6eFVqTQzGex+RN4viJaictLoZrYdOir5Z0vvPLGds3/773eAAwYBO8ZQUsBJmqSEjOT2SNAvCA0TeVnRVoOrlZnN/VndGA8eIGJg4mOssqam9sRq6gEWLy1LZ/Nwlbm3s9/Le/cqHQBAOnRuxL2+gIjAyNJNBBMkEUddddWKp4eZzfHZXhE8KyJURnzml5COqtra4G8eJTIzYW9D96S5lbvnw+dAaw45BK5YSsjAMaKcjTTs7lF4NwAVu0FR2f6Lo54B1fViRSAHJohqWOrLtKqvDv78c1IJDjeVU1/72J2xgFvnw0SfMhUI4nxmzSWGuJFAKNDKVawbHBnvZW3eMq+/onX50Wa5BCMq/E507z+YhrNC4th3hi0qO8l3e8BMgY2Ej8vfSNMWMQ0WYELRWaqUlZz05lnX5hpDpV1YuwAAAAASUVORK5CYII=', 'base64');
const sentinel = new TextEncoder().encode('SAVED');

for (const format of ['jp2', 'j2k', 'j2c', 'jpc', 'jpm', 'jpt']) {
  for (const output of [`out.${format}`, `out.${format.toUpperCase()}`, `${format}:out`, `${format.toUpperCase()}:out.png`]) {
    for (const existing of [false, true]) {
      test(`refuses ${output}, existing=${existing}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const path = output.includes(':') ? output.slice(output.indexOf(':') + 1) : output;
        let stderr = '';
        try {
          await writeFuseFile(fs, '/in.png', input);
          if (existing) await writeFuseFile(fs, '/' + path, sentinel);
          const result = await createMagickCommand().execute({
            command: 'magick', args: ['in.png', output], fs, cwd: '/', env: {},
            stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
            stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 1, stderr);
          assert.ok(stderr.includes('no encode delegate'), stderr);
          assert.ok(stderr.includes(format.toUpperCase()), stderr);
          assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(),
            existing ? ['in.png', path].sort() : ['in.png']);
          assert.deepEqual(await readFuseFile(fs, '/in.png'), new Uint8Array(input));
          if (existing) assert.deepEqual(await readFuseFile(fs, '/' + path), sentinel);
        } finally { await fs.destroy(); }
      });
    }
  }
}

for (const args of [['in.png', 'jpt:-'], ['in.png', '-write', 'jpt:out', 'null:'], ['in.png', 'jp2:-'], ['in.png', '-write', 'j2k:out', 'null:']]) {
  test(`refuses ${args.join(' ')}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      await writeFuseFile(fs, '/in.png', input);
      await writeFuseFile(fs, '/out', sentinel);
      const result = await createMagickCommand().execute({
        command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes('no encode delegate'), stderr);
      assert.deepEqual(await readFuseFile(fs, '/out'), sentinel);
      assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['in.png', 'out']);
    } finally { await fs.destroy(); }
  });
}

for (const output of ['out.png', 'png:out.jp2', 'png:out.jpt']) {
  test(`writes PNG for ${output}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      await writeFuseFile(fs, '/in.png', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['in.png', output], fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const bytes = await readFuseFile(fs, '/' + (output.includes(':') ? output.slice(output.indexOf(':') + 1) : output));
      assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    } finally { await fs.destroy(); }
  });
}
