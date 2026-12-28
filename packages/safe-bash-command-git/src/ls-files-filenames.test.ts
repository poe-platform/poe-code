import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand } from './index.js';

// Pathname bytes recorded from native Git 2.56.1 with core.quotePath true/false.
const cases = [
  ["plain.txt", "plain.txt", "plain.txt"],
  ["space name.txt", "space name.txt", "space name.txt"],
  ["tab\tname.txt", "\"tab\\tname.txt\"", "\"tab\\tname.txt\""],
  ["line\nname.txt", "\"line\\nname.txt\"", "\"line\\nname.txt\""],
  ["quote\"name.txt", "\"quote\\\"name.txt\"", "\"quote\\\"name.txt\""],
  ["back\\slash.txt", "\"back\\\\slash.txt\"", "\"back\\\\slash.txt\""],
  ["café.txt", "\"caf\\303\\251.txt\"", "café.txt"],
  ["\uFEFFlead.txt", "\"\\357\\273\\277lead.txt\"", "\uFEFFlead.txt"],
  ["café\t.txt", "\"caf\\303\\251\\t.txt\"", "\"café\\t.txt\""],
];

for (const [name, quoted, unquoted] of cases) {
  test(`ls-files filename bytes ${JSON.stringify(name)} through the published engine`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const command = createGitCommand();
      const run = async (args: string[]) => {
        const stdout: Buffer[] = [], stderr: Buffer[] = [];
        const result = await command.execute({
          command: 'git', args, cwd: '/repo', env: {}, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes: Uint8Array) { stdout.push(Buffer.from(bytes)); } },
          stderr: { async write(bytes: Uint8Array) { stderr.push(Buffer.from(bytes)); } },
        } as CommandContext);
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).length, 0);
        return Buffer.concat(stdout);
      };
      await run(['init', '-b', 'main']);
      await writeFuseFile(fs, `/repo/${name}`, Buffer.from('old\n'));
      await run(['add', '.']);
      for (const [config, text] of [['true', quoted], ['false', unquoted]]) {
        for (const nul of [false, true]) {
          for (const stage of [false, true]) {
            const args = ['-c', `core.quotePath=${config}`, 'ls-files'];
            if (nul) args.push('-z');
            if (stage) args.push('--stage');
            const prefix = stage ? '100644 3367afdbbf91e638efe983616377c60477cc6612 0\t' : '';
            assert.deepEqual(await run(args), Buffer.from(prefix + (nul ? name + '\0' : text + '\n')), args.join(' '));
          }
        }
      }
    } finally {
      await fs.destroy();
    }
  });
}
