import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { installPythonShellModule } from './shell-module.js';

test('subprocess redirects binary output through guest descriptors without closing caller files', () => {
  let source = '', registration = '';
  installPythonShellModule({ globals: { set(_name, value) { source = String(value); }, delete() {} }, runPython(value) { registration = value; } });
  const result = spawnSync('python3', ['-B', '-c', String.raw`
import sys, json, types, os
from unittest.mock import patch
bundle = json.load(sys.stdin)
_safe_shell_source = bundle['source']
exec(bundle['registration'])
import subprocess, poe_shell
class File:
    def __init__(self, fd): self.fd, self.closed = fd, False
    def fileno(self):
        if self.closed: raise ValueError('I/O operation on closed file')
        return self.fd
files = {3: bytearray(b'prefix'), 4: bytearray()}
def write(fd, data):
    if fd not in files: raise OSError(9, 'Bad file descriptor')
    count = min(2, len(data))
    files[fd].extend(data[:count])
    return count
requests = []
def call(capability, request):
    requests.append(request)
    if request['op'] == 'available': return True
    if request['op'] == 'spawn':
        if request['stdout'] == 'unwritable':
            return {'pid': 2, 'chunkSize': 16}
        assert request['stdout'] == 'pipe'
        return {'pid': 1, 'chunkSize': 16}
    if request['op'] == 'exchange':
        if request['pid'] == 2:
            return dict(written=0, stdout=[], stderr=[], returncode=1, done=True, timeout=False)
        merged = requests[-2].get('stderr') == 'stdout'
        return dict(written=0, stdout=[255, 0, 42] + ([97] if merged else []), stderr=[] if merged else [97], returncode=0, done=True, timeout=False)
    if request['op'] in ('close', 'release'): return None
    raise AssertionError(request)
host = types.ModuleType('safe_host')
host.call, host.HostError = call, RuntimeError
sys.modules['safe_host'] = host
out, err = File(3), File(4)
with patch('os.write', write):
    result = subprocess.run(['tool'], stdout=out, stderr=err, text=True, encoding='ascii', check=True)
    assert result.stdout is result.stderr is None
    assert files[3] == b'prefix\xff\0*' and files[4] == b'a', files
    assert not out.closed and not err.closed
    files[3].clear()
    subprocess.run(['tool'], stdout=out, stderr=out, check=True)
    assert files[3] == b'\xff\0*a', files
    out.closed = True
    before = len(requests)
    try: subprocess.run(['tool'], stdout=out)
    except ValueError: pass
    else: raise AssertionError('closed output accepted')
    assert len(requests) == before
    try: subprocess.run(['tool'], stdout=File(99), check=True)
    except subprocess.CalledProcessError as error: assert error.returncode == 1
    else: raise AssertionError('read-only output accepted')
    poe_shell._virtual_subprocess_enabled = False
    from contextlib import contextmanager
    @contextmanager
    def stream(capability, request):
        assert capability == 'shell'
        assert request['argv'] == ['tool']
        yield iter([{'type':'stdout', 'data':[255, 0, 42]}, {'type':'stderr', 'data':[97]}, {'type':'exit', 'returncode':0}])
    host.stream = stream
    out.closed = False
    files[3].clear()
    result = subprocess.run(['tool'], stdout=out, stderr=out, check=True)
    assert result.stdout is result.stderr is None
    assert files[3] == b'\xff\0*a', files
`], { input: JSON.stringify({ source, registration }), encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
});
