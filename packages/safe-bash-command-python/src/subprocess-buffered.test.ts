import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { pythonSubprocessModule } from './subprocess-module.js';

for (const [stream, bufsize, text] of [['stdout', -1, false], ['stdout', 0, false], ['stderr', -1, true]] as const) {
  test(`Python communicate preserves partially read ${stream} (bufsize=${bufsize}, text=${text})`, () => {
    const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3', ['-B', '-c', `
import sys, types, os, math, subprocess
active = True
reads = 0
releases = 0
payload = ${text ? "b'ab\\x80cd\\r\\n'" : "b'abcdef\\n'"}
def call(capability, request):
    global active, reads, releases
    op = request['op']
    if op == 'available': return True
    if op == 'spawn': return {'pid': 1, 'chunkSize': 16}
    assert active, 'retired process must not receive host calls'
    if op == 'read':
        reads += 1
        return list(payload) if reads == 1 else []
    if op == 'exchange': return {'written': 0, 'stdout': [], 'stderr': [], 'returncode': 0, 'done': True}
    if op == 'wait': return {'returncode': 0}
    if op == 'close': return None
    if op == 'release': active = False; releases += 1; return None
    raise AssertionError(op)
host = types.ModuleType('safe_host')
host.call, host.HostError = call, RuntimeError
sys.modules['safe_host'] = host
exec(${JSON.stringify(pythonSubprocessModule)})
child = _Popen(['tool'], ${stream}=subprocess.PIPE, bufsize=${bufsize}, ${text ? "encoding='ascii', errors='replace'" : 'text=False'}, env={})
pipe = child.${stream}
assert pipe.read(2) == ${text ? "'ab'" : "b'ab'"}
remaining = ${text ? "'\\ufffdcd\\n'" : "b'cdef\\n'"}
expected = ${stream === 'stdout' ? '(remaining, None)' : '(None, remaining)'}
assert child.communicate() == expected
assert child.communicate() == expected
assert child.returncode == 0 and pipe.closed
assert not active and releases == 1
`], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
  });
}
