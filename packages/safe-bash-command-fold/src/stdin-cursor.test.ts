import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { createFoldCommand, fold } from './command.js';
import { nativeSource } from './test-filesystem.js';

for (const sdk of [false, true]) {
  for (const replayable of [false, true]) {
    test(`${sdk ? 'SDK' : 'CLI'} retains one stdin cursor with ${replayable ? 'replayable' : 'one-shot'} input`, async () => {
      const encoder = new TextEncoder();
      const stdout: number[] = [], stderr: number[] = [];
      const cleanups: (() => void | Promise<void>)[] = [];
      let acquisitions = 0, closes = 0;
      const input = async function* () {
        try { yield encoder.encode('abc'); }
        finally { closes++; }
      };
      const cursor = input();
      const files = ['-', 'file', '-', 'file'];
      const args = createCommandArguments(['-w2', ...files]);
      const context = {
        command: 'fold', args: args.args, argumentValues: args, cwd: '/vfs', env: {},
        signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { acquisitions++; return replayable ? input() : cursor; } },
        stdout: { async write(bytes: Uint8Array) { stdout.push(...bytes); } },
        stderr: { async write(bytes: Uint8Array) { stderr.push(...bytes); } },
        registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); },
        fs: await nativeSource(['/vfs/file'], () => (async function* () { yield encoder.encode('XYZ'); })()),
      } as CommandContext;
      try {
        const result = sdk ? await fold(context, { width: 2, files }) : await createFoldCommand().execute(context);
        // GNU fold consumes stdin once; each named file is opened independently.
        assert.equal(new TextDecoder().decode(Uint8Array.from(stdout)), 'ab\ncXY\nZXY\nZ');
        assert.equal(result.exitCode, 0);
        assert.deepEqual(stderr, []);
        assert.equal(acquisitions, 1);
        assert.equal(closes, 1);
        if (sdk) {
          const accounting = result as Awaited<ReturnType<typeof fold>>;
          assert.equal(accounting.filesRead, 4);
          assert.equal(accounting.filesFailed, 0);
          assert.equal(accounting.accounting.inputBytes, 9);
        }
      } finally {
        await Promise.all(cleanups.map(cleanup => cleanup()));
      }
      assert.equal(closes, 1);
    });
  }
}
