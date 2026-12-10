import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { createCsvkitCommands } from '../../src/commands/csvkit/index.js';
import { utf8Codec } from 'safe-bash-command-csvkit';
import reference from '../../../../docs/csvkit/in2csv-reference.json' with { type: 'json' };

test('closing stdout during a side-file write drains sibling files through invocation cleanup', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/book.xlsx', Buffer.from(reference.binary['book.xlsx'], 'base64'));
  const consumer = new AbortController(); const caller = new AbortController(); const reason = new Error('stdout consumer closed');
  const core = fs; let triggered = false;
  const native = { ...core, async write(...args: Parameters<NonNullable<typeof core.write>>) {
    if (!triggered) { triggered = true; consumer.abort(reason); }
    await Promise.resolve();
    return core.write!(...args);
  } };
  const command = createCsvkitCommands({ codecs: [utf8Codec], locale: { profile: 'C', timezone: 'UTC', formatNumber: () => '' },
    clock: { now: () => 0 }, terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 }
  }).find(item => item.name === 'in2csv')!;
  const cleanups: (() => void | Promise<void>)[] = []; const writes: string[] = [];
  const write = async (bytes: Uint8Array) => { writes.push(new TextDecoder().decode(bytes)); };
  await assert.rejects(Promise.resolve(command.execute({ command: 'in2csv', args: ['--write-sheets','-','/book.xlsx'], cwd: '/', env: {}, fs: native,
    signal: caller.signal, stdin: { async *[Symbol.asyncIterator]() { assert.fail('named workbook does not consume stdin'); yield new Uint8Array(); } },
    stdout: { write, ownedOutput: { write, consumerClosed: consumer.signal } }, stderr: { write: async () => { assert.fail('stdout closure cannot produce diagnostics'); } },
    registerCleanup: cleanup => { cleanups.push(cleanup); }
  })), caught => caught === reason);
  await Promise.all(cleanups.map(cleanup => cleanup()));
  assert.deepEqual(writes, ['n,text\n','3,second\n']);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/book_0.csv')), 'n,text\n2.5,é\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/book_1.csv')), 'n,text\n3,second\n');
  assert.equal(caller.signal.aborted, false);
});
