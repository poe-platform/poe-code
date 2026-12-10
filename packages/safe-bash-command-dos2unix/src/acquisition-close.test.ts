import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import type { CommandContext, InvocationCleanup } from "safe-bash-contracts";
import { createDos2unixCommand } from "./index.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

for (const origin of ['caller', 'registered-close'] as const) {
  for (const held of [false, true]) {
    test(`admitted native open acquisition cleanup after ${origin}, held ${held}`, async testContext => {
      const memory = createMemoryFuseFileSystem(), caller = new AbortController(), release = deferred();
      await writeFuseFile(memory, '/input', Uint8Array.of(65, 13, 10));
      let close: InvocationCleanup | undefined, closure: Promise<void> | undefined;
      let acquisitions = 0, returns = 0, pulls = 0, settled = false;
      const core = { ...memory }, open = core.open, releaseHandle = core.release;
      let inputHandle: import("@poe-code/safe-fs/runtime-core").FuseFileHandle | undefined;
      core.open = async (...args) => {
        acquisitions++;
        inputHandle = await open(...args);
        if (origin === 'caller') caller.abort(false);
        else { assert.ok(close); closure = Promise.resolve(close()); }
        return inputHandle;
      };
      core.read = async () => { pulls++; assert.fail('closed input must never advance'); };
      core.release = async (...args) => {
        if (args[1] === inputHandle) { returns++; if (held) await release.promise; }
        return releaseHandle(...args);
      };
      const context: CommandContext = {
        command: 'dos2unix', args: ['-q', '-n', '/input', '/output'], cwd: '/', env: { LC_ALL: 'C' }, fs: core, signal: caller.signal,
        stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() { assert.fail('no stdout'); } }, stderr: { async write() { assert.fail('no diagnostics after closure'); } },
        registerCleanup(cleanup) { assert.equal(this, context); close = cleanup; },
      };
      const execution = Promise.resolve(createDos2unixCommand().execute(context));
      void execution.then(() => { settled = true; }, () => { settled = true; });
      try {
        await setImmediate();
        testContext.diagnostic(JSON.stringify({ origin, held, acquisitions, returns, pulls, settled }));
        assert.equal(acquisitions, 1);
        assert.equal(returns, 1, 'owned cleanup must not disappear on registered close');
        if (held) assert.equal(settled, false, 'admitted cooperative return must drain');
        assert.equal(pulls, 0);
        release.resolve();
        await assert.rejects(execution, error => origin === 'caller' ? Object.is(error, false) : error instanceof Error);
        assert.deepEqual((await readFuseDirectory(memory, '/')).map(entry => new TextDecoder().decode(entry.name)), ['input']);
        assert.deepEqual(await readFuseFile(memory, '/input'), Uint8Array.of(65, 13, 10));
      } finally { release.resolve(); await execution.catch(() => {}); await closure; }
    });
  }
}
