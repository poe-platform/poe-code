import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';
import { createNodeCommand as createPublicNodeCommand } from './commands/node/index.js';
import { createNodeCommand as createPortableNodeCommand } from './commands/node/browser.js';

for (const [entrypoint, factory] of Object.entries({ embedded: createNodeCommand, public: createPublicNodeCommand, portable: createPortableNodeCommand })) {
  for (const failure of [false, true]) {
    test(`${entrypoint}: omitted timeout permits elapsed time and ${failure ? 'guest errors' : 'completion'}`, async t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
      t.mock.method(performance, 'now', () => 0);
      const schedule = t.mock.method(globalThis, 'setTimeout');
      const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
      const fs = createMemoryFuseFileSystem();
      const release = t.mock.method(fs, 'release');
      let stdout = '', stderr = '';
      try {
        const result = await factory().execute({
          command: 'node', args: ['-e', `
            require('fs').openSync('/retained', 'w');
            process.on('exit', () => console.log('exit'));
            console.log('started');
            let sum = 0; for (let i = 0; i < 100000; i++) sum += i;
            ${failure ? "throw new Error('guest failure');" : "console.log(sum);"}
          `],
          fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
          stdout: { async write(bytes) {
            stdout += new TextDecoder().decode(bytes);
            if (stdout === 'started\n') t.mock.timers.tick(6000);
          } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, failure ? 1 : 0, stderr);
        assert.equal(stdout, failure ? 'started\nexit\n' : 'started\n4999950000\nexit\n');
        if (failure) assert.match(stderr, /^Error: guest failure\n/);
        else assert.equal(stderr, '');
        assert.equal(schedule.mock.callCount(), 0, 'no invocation timer by default');
        assert.equal(release.mock.callCount(), 1);
        assert.equal(dispose.mock.callCount(), 1);
        const vm = dispose.mock.calls[0]!.this;
        assert.ok(vm instanceof QuickJSAsyncContext);
        assert.equal(vm.alive, false);
      } finally { await fs.destroy(); }
    });
  }
}

for (const timeoutMs of [undefined, 50]) {
  for (const outcome of ['completion', 'cancellation', 'cleanup', ...(timeoutMs === undefined ? [] : ['timeout'])]) {
    test(`${outcome} releases guest timers, VM and files with timeout ${timeoutMs}`, async t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
      t.mock.method(performance, 'now', () => 0);
      const fs = createMemoryFuseFileSystem();
      const release = t.mock.method(fs, 'release');
      const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
      const clear = t.mock.method(globalThis, 'clearTimeout');
      const controller = new AbortController();
      const reason = new Error('caller cancelled');
      let sleeping!: () => void;
      const ready = new Promise<void>(resolve => { sleeping = resolve; });
      const guestDelay = outcome === 'timeout' ? 100 : 10;
      const setTimer = globalThis.setTimeout;
      const schedule = t.mock.method(globalThis, 'setTimeout', (...args: Parameters<typeof setTimeout>) => {
        const timer = setTimer(...args);
        if (args[1] === guestDelay) sleeping();
        return timer;
      });
      let cleanup!: () => void | Promise<void>;
      let stdout = '', stderr = '';
      const execution = Promise.resolve(createNodeCommand(timeoutMs === undefined ? {} : { limits: { timeoutMs } }).execute({
        command: 'node', args: ['-e', `
          require('fs').openSync('/retained', 'w');
          setTimeout(() => console.log('finished'), ${guestDelay});
          ${outcome === 'completion' ? '' : "setTimeout(() => console.log('late'), 10000);"}
        `],
        fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource(''),
        registerCleanup(callback) { cleanup = callback; },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      }));
      const settled = execution.then(value => ({ value }), error => ({ error }));
      try {
        await ready;
        if (outcome === 'cancellation') controller.abort(reason);
        else if (outcome === 'cleanup') await cleanup();
        else if (outcome === 'timeout') t.mock.timers.tick(50);
        else t.mock.timers.tick(10);
        const result = await settled;
        if (outcome === 'cancellation') {
          assert.ok('error' in result);
          assert.equal(result.error, reason);
          assert.equal(stderr, '');
        } else {
          assert.ok('value' in result);
          assert.equal(result.value.exitCode, outcome === 'completion' ? 0 : 1, stderr);
          if (outcome === 'timeout') assert.equal(stderr, 'node: Node execution deadline exceeded\n');
        }
        assert.equal(stdout, outcome === 'completion' ? 'finished\n' : '');
        assert.equal(release.mock.callCount(), 1);
        assert.equal(dispose.mock.callCount(), 1);
        const vm = dispose.mock.calls[0]!.this;
        assert.ok(vm instanceof QuickJSAsyncContext);
        assert.equal(vm.alive, false);
        const deadline = schedule.mock.calls.find(call => call.arguments[1] === timeoutMs);
        if (timeoutMs !== undefined) {
          assert.ok(deadline);
          assert.ok(clear.mock.calls.some(call => call.arguments[0] === deadline.result));
        }
        if (outcome === 'cancellation' || outcome === 'cleanup' || outcome === 'timeout') {
          const wait = schedule.mock.calls.find(call => call.arguments[1] === guestDelay)!;
          assert.ok(clear.mock.calls.some(call => call.arguments[0] === wait.result));
        }
        const output = stdout;
        t.mock.timers.tick(10000);
        assert.equal(stdout, output, 'no callbacks after disposal');
      } finally { controller.abort(); await settled; await fs.destroy(); }
    });
  }
}

test('explicit timeout must be a positive safe integer or Infinity', () => {
  assert.doesNotThrow(() => createNodeCommand({ limits: { timeoutMs: Infinity } }));
  for (const timeoutMs of [0, -1, NaN, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createNodeCommand({ limits: { timeoutMs } }), /Invalid node limit: timeoutMs/);
  }
});

for (const [entrypoint, factory] of Object.entries({ embedded: createNodeCommand, public: createPublicNodeCommand, portable: createPortableNodeCommand })) {
  for (const reason of [new Error('owning shell budget'), undefined]) {
    test(`${entrypoint}: synchronous budget failure preserves ${reason === undefined ? 'undefined' : 'error identity'} and disposes the guest`, async t => {
      const fs = createMemoryFuseFileSystem();
      const release = t.mock.method(fs, 'release');
      const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
      let started = 0, stdout = '', stderr = '';
      try {
        const execution = Promise.resolve(factory().execute({
          command: 'node', args: ['-e', `
            require('fs').openSync('/retained', 'w');
            process.on('exit', () => console.log('exit'));
            console.log('started');
            const end = Date.now() + 500;
            while (Date.now() < end) {}
            console.log('finished');
          `],
          fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
          ...{ checkBudget() { if (started && performance.now() - started >= 25) throw reason; } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); started ||= performance.now(); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }));
        const outcome = await execution.then(value => ({ value }), error => ({ error }));
        assert.ok('error' in outcome, 'budget failure must escape the command');
        assert.equal(outcome.error, reason);
        assert.equal(stdout, 'started\n');
        assert.equal(stderr, '');
        assert.ok(performance.now() - started < 400, 'interrupt the CPU loop before its 500 ms fallback');
        assert.equal(release.mock.callCount(), 1);
        assert.equal(dispose.mock.callCount(), 1);
        const vm = dispose.mock.calls[0]!.this;
        assert.ok(vm instanceof QuickJSAsyncContext);
        assert.equal(vm.alive, false);
      } finally { await fs.destroy(); }
    });
  }
}
