import assert from 'node:assert/strict';
import test from 'node:test';
import { evalSyncFd, type SyncFdVfsNode } from './index.js';

for (const args of [['-tx'], ['-tf', '-tx'], ['-tx', '-tf'], ['-tf']]) {
  test(`sync fd executable filtering: ${args.join(' ')}`, () => {
    const children = [
      { name: 'noexec', type: 'file', size: 0, mode: 0o644 },
      { name: 'yesexec', type: 'file', size: 0, mode: 0o755 },
    ] satisfies NonNullable<SyncFdVfsNode['children']>;
    assert.equal(evalSyncFd(['-I', ...args], '/input', path => {
      assert.equal(path, '/input');
      return { type: 'directory', size: 0, children };
    }), args.includes('-tx') ? 'yesexec\n' : 'noexec\nyesexec\n');
  });

  test(`sync fd does not invent unavailable executable metadata: ${args.join(' ')}`, () => {
    assert.equal(evalSyncFd(['-I', ...args], '/input', path => {
      assert.equal(path, '/input');
      return { type: 'directory', size: 0, children: [{ name: 'unknown', type: 'file', size: 0 }] };
    }), args.includes('-tx') ? undefined : 'unknown\n');
  });
}
