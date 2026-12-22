import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { pythonSubprocessModule } from './subprocess-module.js';

for (const scenario of ['poll', 'close-after-wait']) {
  test(`Python subprocess releases completed handles after ${scenario}`, () => {
    const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3', ['-B', '-c', `
import sys, types, os, math, subprocess
active = {}
released = []
next_pid = 0
def call(capability, request):
    global next_pid
    assert capability == 'subprocess'
    op = request['op']
    if op == 'available': return True
    if op == 'spawn':
        assert len(active) < 2, 'child slots were not released'
        next_pid += 1
        active[next_pid] = {'polls': 0}
        return {'pid': next_pid, 'chunkSize': 16}
    pid = request['pid']
    child = active[pid]
    if op == 'poll':
        child['polls'] += 1
        return {'returncode': None if child['polls'] == 1 else 7}
    if op == 'wait': return {'returncode': 7}
    if op == 'close': return None
    if op == 'release':
        released.append(pid)
        del active[pid]
        return None
    raise AssertionError(op)
host = types.ModuleType('safe_host')
host.call, host.HostError = call, RuntimeError
sys.modules['safe_host'] = host
exec(${JSON.stringify(pythonSubprocessModule)})
for i in range(4):
    if ${JSON.stringify(scenario)} == 'poll':
        child = _Popen(['tool'])
        assert child.poll() is None
        assert child.pid in active
        assert child.poll() == 7
        assert not active, active
        assert child.poll() == child.wait() == 7
    else:
        child = _Popen(['tool'], stdout=subprocess.PIPE)
        assert child.wait() == 7
        assert child.pid in active, 'an open pipe must retain its host handle'
        child.stdout.close()
        assert not active, active
        child.stdout.close()
        assert child.poll() == 7
    assert not active, active
assert released == [1, 2, 3, 4], released
`], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
  });
}
