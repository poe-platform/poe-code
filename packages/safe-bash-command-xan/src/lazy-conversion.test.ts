import assert from 'node:assert/strict';
import * as module from 'node:module';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';

test('registration and CSV operations defer conversion libraries until first conversion', {
  skip: typeof module.registerHooks !== 'function' && 'requires Node module load hooks'
}, async () => {
  const libraries = ['@e965/xlsx', 'hyparquet', 'hyparquet-compressors', 'marked', 'smol-toml'];
  const modules = new Map<string, string>();
  const loads = new Map<string, number>();
  const hooks = module.registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (libraries.includes(specifier)) modules.set(result.url, specifier);
      return result;
    },
    load(url, context, nextLoad) {
      const name = modules.get(url);
      if (name) loads.set(name, (loads.get(name) ?? 0) + 1);
      return nextLoad(url, context);
    }
  });
  const fs = createMemoryFuseFileSystem();
  try {
    const { createXanCommand } = await import('./index.js');
    const command = createXanCommand();
    async function run(args: string[], input = 'a,b\n1,2\n3,4\n') {
      const values = createCommandArguments(args);
      let stdout = '', stderr = '';
      const result = await command.execute({
        command: 'xan', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
        stdin: toByteSource(input), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      return { ...result, stdout, stderr };
    }
    assert.equal(loads.size, 0, 'registration must not load conversion libraries');
    for (const args of [['--help'], ['from', '--help'], ['to', '--help'], ['count'], ['select', 'a'], ['enum'], ['dedup'], ['transpose']]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.length);
      assert.equal(loads.size, 0, args.join(' '));
    }
    for (const args of [['from', '--unknown'], ['to', 'json', '/missing.csv']]) {
      assert.equal((await run(args)).exitCode, 1);
      assert.equal(loads.size, 0, 'invalid arguments and missing input precede conversion');
    }
    assert.equal((await run(['to', 'json'], 'a,b\n1\n')).exitCode, 1);
    assert.equal(loads.size, 0, 'CSV validation precedes conversion');
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await run(['from', '-f', 'toml', '--root', 'rows'], '[[rows]]\na=1\nb=2\n'), {
        exitCode: 0, stdout: 'a,b\n1,2\n', stderr: ''
      });
      assert.deepEqual(await run(['to', 'json']), {
        exitCode: 0, stdout: '[\n  {\n    "a": 1,\n    "b": 2\n  },\n  {\n    "a": 3,\n    "b": 4\n  }\n]\n', stderr: ''
      });
      assert.deepEqual(Object.fromEntries(loads), Object.fromEntries(libraries.map(name => [name, 1])));
    }
  } finally {
    hooks.deregister();
    await fs.destroy();
  }
});
