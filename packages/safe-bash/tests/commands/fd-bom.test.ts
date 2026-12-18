import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { getCommandArguments } from 'safe-bash-contracts';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

const encoder = new TextEncoder();

test('bundled fd preserves leading U+FEFF in output, matching and metadata lookup', async () => {
  const fs = await fixture({ '\uFEFFname': '', name: 'x' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    for (const [command, expected] of [
      ['fd -I', 'name\n\uFEFFname\n'],
      ['fd -I -S 0b', '\uFEFFname\n'],
      ['fd -I -S 1b', 'name\n'],
      ['fd -I -0', './name\0./\uFEFFname\0'],
      ["fd -I '^name$'", 'name\n'],
      ["fd -I '^\uFEFFname$'", '\uFEFFname\n'],
    ] as const) {
      const result = await shell.exec(`${command} > /output`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      // Compare bytes: decoding a leading BOM would hide the original defect.
      assert.deepEqual(await readFuseFile(fs, '/output'), encoder.encode(expected), command);
    }
  } finally { await shell.dispose(); }
});

test('bundled fd preserves leading U+FEFF in execution argument bytes', async () => {
  const fs = await fixture({ '\uFEFFname': '', name: 'x' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  const paths: Uint8Array[] = [];
  shell.register({ name: 'inspect', execute(context) {
    paths.push(getCommandArguments(context).bytes(0)!);
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec('fd -I -j1 -x inspect {}');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(paths, [encoder.encode('./name'), encoder.encode('./\uFEFFname')]);
  } finally { await shell.dispose(); }
});
