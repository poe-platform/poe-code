import assert from 'node:assert/strict';
import test from 'node:test';
import type { CommandContext } from 'safe-bash-contracts/command';
import { registerInternalYieldCheckpoint, registerYieldCheckpoint } from 'safe-bash-contracts/yield';
import { cutCsv } from './behavior.js';
import { csvcut, csvcutCommand } from './command.js';
import { parseCsvRecords } from './engine.js';

for (const entry of ['CLI', 'SDK', 'cutCsv', 'parseCsvRecords'] as const) {
  for (const denial of ['internal', 'external', undefined] as const) {
    test(`${entry} inherits checkpoints ${denial ? `and preserves ${denial} denial` : 'without duplicate calls'}`, async () => {
      const parent = new AbortController();
      const sentinel = new Error('parent budget denied');
      let internalCalls = 0, externalCalls = 0, reads = 0, retired = 0;
      const cleanups: (() => Promise<void>)[] = [];
      const output: unknown[] = [];
      const errors: Uint8Array[] = [];
      registerInternalYieldCheckpoint(parent.signal, () => {
        internalCalls++;
        if (denial === 'internal') throw sentinel;
      });
      registerYieldCheckpoint(parent.signal, () => {
        externalCalls++;
        if (denial === 'external') throw sentinel;
      });
      const source = {
        [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
          return {
            async next() {
              return ++reads === 1
                ? { done: false, value: new TextEncoder().encode('a\nx\n') }
                : { done: true, value: undefined };
            },
            async return() {
              retired++;
              return { done: true, value: undefined };
            }
          };
        }
      };
      const registerCleanup = (cleanup: () => Promise<void>): void => { cleanups.push(cleanup); };
      const run = async (): Promise<void> => {
        if (entry === 'CLI' || entry === 'SDK') {
          const context = {
            command: 'csvcut', args: [], cwd: '/', env: {}, fs: {},
            signal: parent.signal, stdin: source, registerCleanup,
            stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
            stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
          } as unknown as CommandContext;
          const result = entry === 'CLI' ? await csvcutCommand.execute(context) : await csvcut(context, {});
          assert.equal(result.exitCode, 0);
        } else {
          const stream = entry === 'cutCsv'
            ? cutCsv(() => source, {}, { signal: parent.signal, registerCleanup })
            : parseCsvRecords(() => source, { signal: parent.signal });
          for await (const row of stream) output.push(row);
        }
      };
      if (denial) {
        await assert.rejects(run(), error => error === sentinel);
        assert.equal(reads, 1);
        assert.deepEqual(output, []);
      } else {
        await run();
        assert.equal(reads, 2);
        assert.equal(output.length, 2);
      }
      await Promise.all(cleanups.map(cleanup => cleanup()));
      assert.equal(internalCalls, 1);
      assert.equal(externalCalls, denial === 'internal' ? 0 : 1);
      assert.equal(retired, 1);
      assert.deepEqual(errors, []);
      assert.equal(parent.signal.aborted, false);
    });
  }
}
