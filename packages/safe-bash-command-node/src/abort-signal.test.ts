import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function evaluate(source: string) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    return stdout;
  } finally { await fs.destroy(); }
}

test('AbortSignal identifies registrations by callback and capture', async () => {
  // Recorded Node 22/24 and Bun counts. Boolean true removal is excluded:
  // Node treats it as false, whereas Bun honors the capture flag.
  assert.equal(await evaluate(`
    const options = [undefined, false, true, { capture: false }, { capture: true }];
    for (const first of options) for (const second of options) {
      let counts = '';
      for (const removal of ['none', undefined, false, { capture: false }, { capture: true }]) {
        const controller = new AbortController();
        let calls = 0;
        const listener = () => calls++;
        controller.signal.addEventListener('abort', listener, first);
        controller.signal.addEventListener('abort', listener, second);
        if (removal !== 'none') controller.signal.removeEventListener('abort', listener, removal);
        controller.abort();
        controller.abort();
        counts += calls;
      }
      console.log(counts);
    }
  `), [
    '10001', '10001', '21111', '10001', '21111',
    '10001', '10001', '21111', '10001', '21111',
    '21111', '21111', '11110', '21111', '11110',
    '10001', '10001', '21111', '10001', '21111',
    '21111', '21111', '11110', '21111', '11110',
  ].join('\n') + '\n');
});

test('AbortSignal preserves interleaved capture order, object listeners and once registration', async () => {
  assert.equal(await evaluate(`
    const controller = new AbortController(), signal = controller.signal;
    let calls = 0;
    function listener(event) {
      console.log('function', ++calls, this === signal, event.target === signal);
      if (calls === 1) signal.addEventListener('abort', listener, false);
    }
    const object = { handleEvent(event) { console.log('object', this === object, event.type); } };
    signal.addEventListener('abort', listener, { once: true });
    signal.addEventListener('abort', object, true);
    signal.addEventListener('abort', listener, { capture: true, once: true });
    signal.addEventListener('abort', object, { capture: false, once: true });
    signal.addEventListener('abort', listener, false);
    signal.addEventListener('abort', object, { capture: true });
    controller.abort();
    controller.abort();
  `), 'function 1 true true\nobject true abort\nfunction 2 true true\nobject true abort\nfunction 3 true true\n');
});

test('AbortSignal removes only the matching capture during dispatch and guarded cancellation', async () => {
  assert.equal(await evaluate(`
    for (const capture of [false, true]) {
      const controller = new AbortController(), guard = new AbortController();
      const signal = controller.signal;
      const guarded = () => console.log('guarded', capture);
      const removed = { handleEvent() { console.log('retained', capture); } };
      const blocked = () => console.log('blocked');
      signal.addEventListener('abort', () => {
        signal.removeEventListener('abort', removed, { capture });
        guard.abort();
      });
      signal.addEventListener('abort', guarded, { capture, signal: guard.signal });
      signal.addEventListener('abort', guarded, { capture: !capture });
      signal.addEventListener('abort', removed, false);
      signal.addEventListener('abort', removed, true);
      signal.addEventListener('abort', blocked, { capture, signal: AbortSignal.abort() });
      controller.abort();
      controller.abort();
    }
  `), 'guarded false\nretained false\nguarded true\nretained true\n');
});
