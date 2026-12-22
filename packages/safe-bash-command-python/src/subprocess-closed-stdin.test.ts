import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { pythonSubprocessModule } from './subprocess-module.js';

for (const text of [false, true]) {
  test(`Python communicate accepts empty input after stdin closes (text=${text})`, () => {
    const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3', ['-B', '-c', `
import sys, types, os, math, subprocess
releases = 0
def call(capability, request):
    global releases
    op = request['op']
    if op == 'available': return True
    if op == 'spawn': return {'pid': 1, 'chunkSize': 16}
    if op == 'exchange':
        assert not request['input'] and request['eof']
        return {'written': 0, 'stdout': [], 'stderr': [], 'returncode': 0, 'done': True}
    if op == 'close': return None
    if op == 'release': releases += 1; return None
    raise AssertionError(op)
host = types.ModuleType('safe_host')
host.call, host.HostError = call, RuntimeError
sys.modules['safe_host'] = host
exec(${JSON.stringify(pythonSubprocessModule)})
child = _Popen(['tool'], stdin=subprocess.PIPE, text=${text ? 'True' : 'False'}, env={})
child.stdin.close()
assert child.communicate(input=${text ? "''" : "b''"}) == (None, None)
assert child.returncode == 0 and releases == 1
`], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
  });

  test(`Python communicate rejects input after stdin closes (text=${text})`, () => {
    const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3', ['-B', '-c', `
import sys, types, os, math, subprocess
def call(capability, request):
    op = request['op']
    if op == 'available': return True
    if op == 'spawn': return {'pid': 1, 'chunkSize': 16}
    if op == 'wait': return {'returncode': 0}
    if op in ('close', 'release'): return None
    raise AssertionError('closed stdin must not exchange input: ' + op)
host = types.ModuleType('safe_host')
host.call, host.HostError = call, RuntimeError
sys.modules['safe_host'] = host
exec(${JSON.stringify(pythonSubprocessModule)})
child = _Popen(['tool'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=${text ? 'True' : 'False'}, env={})
child.stdin.close()
try:
    child.communicate(input=${text ? "'must not disappear'" : "b'must not disappear'"})
except ValueError:
    pass
else:
    raise AssertionError('input was silently discarded')
assert not child._communicating
child.stdout.close()
assert child.wait() == 0
`], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
  });
}
