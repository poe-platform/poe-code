import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { pythonHostModule } from './host-module.js';

test('a failed host stream keeps its timeout error after the host retires it', () => {
  const result = spawnSync('python3', ['-B', '-c', `
import sys, types
native = types.ModuleType('_safe_native_fs')
native.request = lambda request: None
sys.modules['_safe_native_fs'] = native
exec(${JSON.stringify(pythonHostModule)})
import safe_host
def send(operation, **fields):
    if operation == 'stream': return 1
    if operation == 'next': raise safe_host.HostError('deadline', 'timeout')
    raise safe_host.HostError('Unknown Python host stream')
safe_host._send = send
try:
    with safe_host.stream('shell') as events:
        next(events)
except safe_host.HostError as error:
    assert error.code == 'timeout', error.code
else: raise AssertionError('timeout was lost')
events.close()
`], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
});
