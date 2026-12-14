import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs/core';
import { createLlmCommand } from './command.js';
import type { LlmCommandsOptions } from './types.js';

test('collection commands are disabled by default and can be explicitly disabled or enabled', async () => {
  for (const enabled of [undefined, false, true]) {
    const calls: string[] = [];
    const options: LlmCommandsOptions = enabled === undefined ? {} : {
      collections: enabled && { async execute(invocation) {
        calls.push(invocation.command);
        await invocation.write(new TextEncoder().encode('enabled\n'));
        return 0;
      } }
    };
    const command = createLlmCommand(options);
    const fs = createMemoryFuseFileSystem();
    for (const args of [['--help'], ...['collections', 'embed-multi', 'similar'].flatMap(name => [[name], [name, '--help']])]) {
      let stdout = '', stderr = '';
      const result = await command.execute({command: 'llm', args, fs, cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: {[Symbol.asyncIterator]() { return assert.fail('collection routing acquired stdin'); }},
        stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }},
        stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
      });
      if (args[0] === '--help') {
        assert.equal(result.exitCode, 0);
        assert.equal(stderr, '');
        for (const name of ['collections', 'embed-multi', 'similar']) {
          assert.equal(stdout.includes(`  ${name} `), enabled === true);
        }
        assert.ok(stdout.includes('  embed '));
        assert.ok(stdout.includes('  prompt* '));
      } else if (enabled) {
        assert.equal(result.exitCode, 0);
        assert.equal(stdout, 'enabled\n');
        assert.equal(stderr, '');
      } else {
        assert.equal(result.exitCode, 2);
        assert.equal(stdout, '');
        assert.equal(stderr, `Error: llm ${args[0]} is disabled; configure collections to enable it.\n`);
      }
    }
    assert.deepEqual(calls, enabled ? ['collections', 'collections', 'embed-multi', 'embed-multi', 'similar', 'similar'] : []);
    assert.deepEqual(await readFuseDirectory(fs, '/'), []);
  }
});
