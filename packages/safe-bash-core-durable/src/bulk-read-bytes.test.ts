import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded GNU MO catalogue: the message "simple" translates to "translated".
const catalogue = Uint8Array.from(Buffer.from('3hIElQAAAAAGAAAAHAAAAEwAAAAAAAAAAAAAAAAAAAB8AAAACwAAAH0AAAAGAAAAiQAAAAYAAACQAAAABgAAAJcAAAAGAAAAngAAADgAAAClAAAACgAAAN4AAAASAAAA6QAAAAQAAAD8AAAAAwAAAAEBAAAKAAAABQEAAABIZWxsbyAkbmFtZQBlZmZlY3QAZXNjYXBlAHF1b3RlZABzaW1wbGUAQ29udGVudC1UeXBlOiB0ZXh0L3BsYWluOyBjaGFyc2V0PVVURi04Ckxhbmd1YWdlOiBlbl9VUwoASG9sYSAkbmFtZQAkKHByaW50ZiBleGVjdXRlZCkAYVxuYgBhImIAdHJhbnNsYXRlZAA=', 'base64'));

for (const kind of ['source', 'catalogue'] as const) for (const shadow of ['length', 'iterator']) for (const allowed of [false, true]) {
  test(`bulk ${kind} reads admit actual byte storage, shadow=${shadow}, allowed=${allowed}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const payload = kind === 'source' ? new TextEncoder().encode('record loaded') : catalogue;
    const path = kind === 'source' ? '/input' : '/locale/en_US/LC_MESSAGES/durable.mo';
    await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
    await writeFuseFile(fs, path, payload);
    const read = fs.read.bind(fs); let observations = 0;
    fs.read = async (...args) => {
      const bytes = await read(...args);
      if (shadow === 'length') Object.defineProperty(bytes, 'length', { get: () => { observations++; return 0; } });
      else Object.defineProperty(bytes, Symbol.iterator, { value: function* () { observations++; yield 99; } });
      return bytes;
    };
    const calls: string[][] = [];
    const commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
    const source = kind === 'source' ? 'source /input' : 'record $"simple"';
    const limits = allowed ? {} : kind === 'source' ? { maxInputBytes: payload.length - 1 } : { maxReadBytes: payload.length - 1 };
    const options = { fs, commands, limits, env: { LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: '/locale' } };
    let execution = new DurableExecution(source, options);
    try {
      if (!allowed) {
        await assert.rejects(execution.run(), kind === 'source' ? /Input byte limit exceeded/ : /Translation input byte limit exceeded/);
        assert.deepEqual(calls, []);
      } else {
        for (let count = 0; count < 60 && execution.executionState !== 'finished'; count++) {
          await execution.step();
          execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, ...options, invocations: execution.invocations });
        }
        assert.equal(execution.executionState, 'finished');
        assert.deepEqual(calls, [[kind === 'source' ? 'loaded' : 'translated']]);
        assert.equal(JSON.parse(execution.snapshot()).inputBytes, payload.length);
      }
      assert.equal(observations, 0); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  });
}

for (const kind of ['source', 'catalogue']) test(`bulk ${kind} reads reject detached buffers instead of accepting EOF`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(1);
  structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, kind === 'source' ? '/input' : '/locale/en_US/LC_MESSAGES/durable.mo', Uint8Array.of(65));
  fs.read = async () => bytes;
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(kind === 'source' ? 'source /input; record' : 'record $"simple"', {
    fs, commands, env: { LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: '/locale' },
  });
  try {
    await assert.rejects(execution.run(), TypeError);
    assert.equal(calls, 0); assert.equal(execution.executionState, 'failed');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
