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
        assert child.communicate() == (None, None)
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

for (const order of ['read-before-wait', 'wait-before-read']) {
  test(`Python subprocess retires drained pipes after ${order}`, () => {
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
        assert len(active) < 2, 'completed children retained their slots'
        next_pid += 1
        active[next_pid] = {'reads': 0}
        return {'pid': next_pid, 'chunkSize': 16}
    pid = request['pid']
    child = active[pid]
    if op == 'read':
        child['reads'] += 1
        return list(b'hello\\n') if child['reads'] == 1 else []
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
    child = _Popen(['tool'], stdout=subprocess.PIPE)
    if ${JSON.stringify(order)} == 'wait-before-read':
        assert child.wait() == 7
        assert child.pid in active, 'unread output must retain its host handle'
    assert child.stdout.read() == b'hello\\n'
    if ${JSON.stringify(order)} == 'read-before-wait':
        assert child.pid in active, 'EOF alone does not prove the child has exited'
    assert child.wait() == 7
    assert not active, active
    assert not child.stdout.closed, 'EOF must not close the public stream'
    assert child.stdout.read() == b''
    assert child.communicate() == (b'', None)
    assert child.stdout.closed
    assert child.poll() == child.wait() == 7
assert released == [1, 2, 3, 4], released
`], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
  });
}

for (const [bufsize, text] of [[0, false], [-1, true]] as const) {
  test(`Python subprocess keeps unread stderr after stdout EOF (bufsize=${bufsize}, text=${text})`, () => {
    const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3', ['-B', '-c', `
import sys, types, os, math, subprocess
active = {'stdout': 0, 'stderr': 0}
def call(capability, request):
    op = request['op']
    if op == 'available': return True
    if op == 'spawn': return {'pid': 1, 'chunkSize': 16}
    assert active, 'retired process must not receive host calls'
    if op == 'wait': return {'returncode': 0}
    if op == 'read':
        stream = request['stream']
        active[stream] += 1
        return list(stream.encode()) if active[stream] == 1 else []
    if op == 'release': active.clear(); return None
    raise AssertionError(op)
host = types.ModuleType('safe_host')
host.call, host.HostError = call, RuntimeError
sys.modules['safe_host'] = host
exec(${JSON.stringify(pythonSubprocessModule)})
child = _Popen(['tool'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=${bufsize}, text=${text ? 'True' : 'False'})
assert child.stdout.read() == ${text ? "'stdout'" : "b'stdout'"}
assert child.wait() == 0
assert active, 'unread stderr must retain the child handle'
assert child.stderr.read() == ${text ? "'stderr'" : "b'stderr'"}
assert not active
assert not child.stdout.closed and not child.stderr.closed
assert child.stdout.read() == child.stderr.read() == ${text ? "''" : "b''"}
assert child.communicate() == (${text ? "'', ''" : "b'', b''"})
assert child.stdout.closed and child.stderr.closed
`], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
  });
}
