import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { installPythonShellModule } from './shell-module.js';

test('Python shell payloads and subprocess accept string PathLike cwd without changing guest context', () => {
  let source = '', registration = '';
  installPythonShellModule({
    globals: { set(_name, value) { source = String(value); }, delete() {} },
    runPython(value) { registration = value; },
  });
  const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3', ['-B', '-c', String.raw`
import json, os, sys, types, subprocess
from pathlib import Path
from unittest.mock import patch
bundle = json.load(sys.stdin)
_safe_shell_source = bundle['source']
exec(bundle['registration'])
from poe_shell import _payload

class GuestPath(os.PathLike):
 def __init__(self, value): self.value = value
 def __fspath__(self): return self.value

class StringOnly:
 def __str__(self): return '/guest'

class Bridge:
 def __init__(self): self.calls = []
 def call(self, operation, payload):
  assert operation == 'run'
  self.calls.append(payload)
  return {'returncode': 0, 'stdout': (payload['cwd'] + '\n').encode(), 'stderr': b''}

bridge = Bridge()
capability = types.ModuleType('_poe_shell_capability')
capability.bridge = bridge
with patch.dict(sys.modules, {'_poe_shell_capability': capability}), patch('os.getcwd', return_value='/guest'), patch('os.chdir', side_effect=AssertionError('parent cwd changed')), patch.dict(os.environ, {'PARENT': 'kept'}, clear=True):
 for cwd, expected in [(Path.cwd(), '/guest'), (Path('child'), '/guest/child'), (GuestPath('child'), '/guest/child'), (GuestPath('/guest/child'), '/guest/child')]:
  assert _payload(['pwd'], cwd=cwd) == _payload(['pwd'], cwd=os.fspath(cwd))
  assert subprocess.run(['pwd'], cwd=cwd, capture_output=True, text=True, check=True).stdout == expected + '\n'
  assert bridge.calls[-1]['env'] == {'PARENT': 'kept'}
  assert subprocess.check_output(['pwd'], cwd=cwd, text=True, env={'ONLY': 'explicit'}) == expected + '\n'
  assert bridge.calls[-1]['env'] == {'ONLY': 'explicit'}
 for cwd in [42, StringOnly(), GuestPath(42), b'/guest', GuestPath(b'/guest'), '/guest\0bad', Path('/guest\0bad'), GuestPath('/guest\0bad')]:
  count = len(bridge.calls)
  for call in [lambda: _payload(['pwd'], cwd=cwd), lambda: subprocess.run(['pwd'], cwd=cwd), lambda: subprocess.check_output(['pwd'], cwd=cwd)]:
   try: call()
   except TypeError: pass
   else: raise AssertionError('invalid cwd accepted: ' + repr(cwd))
  assert len(bridge.calls) == count, 'invalid cwd reached the bridge'
 assert subprocess.check_output(['pwd'], text=True) == '/guest\n'
 assert os.getcwd() == '/guest'
 assert dict(os.environ) == {'PARENT': 'kept'}
`], { input: JSON.stringify({ source, registration }), encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
