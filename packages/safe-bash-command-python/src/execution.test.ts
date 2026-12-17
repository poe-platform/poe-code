import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { pythonExecution } from './execution.js';
import { parsePythonInvocation } from './invocation.js';

// Execute the maintained guest program, with virtual files held in memory.
// Expected results are recorded CPython behavior, never a second reference run.
function execute(args: string[], options: {env?: Record<string, string>; stdin?: string; files?: Record<string, string>} = {}) {
  const env = options.env ?? {};
  const configuration = parsePythonInvocation(args, env);
  const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3', ['-B', '-S', ...configuration.startupArgs.slice(0, -2), '-c', String.raw`
import sys, json, io, builtins, pkgutil, linecache, importlib.machinery, sysconfig
from unittest.mock import patch
payload = json.load(sys.stdin)
files = {name.replace('pythonVERSION', 'python' + str(sys.version_info.major) + '.' + str(sys.version_info.minor)): value for name, value in payload['files'].items()}
native_open = builtins.open
native_find_spec = importlib.machinery.PathFinder.find_spec
def find_spec(name, path=None, target=None):
 for directory in path or []:
  if directory + '/' + name + '/__init__.py' in files:
   return importlib.machinery.ModuleSpec(name, loader=None, is_package=True)
 return native_find_spec(name, path, target)
def open_file(path, mode='r', *args, **kwargs):
 if path in files:
  return io.BytesIO(files[path].encode()) if 'b' in mode else io.StringIO(files[path])
 return native_open(path, mode, *args, **kwargs)
# The launcher uses the 3.14 traceback API; older development hosts omit it.
if not hasattr(linecache, '_register_code'):
 linecache._register_code = lambda *args: None
sys.stdin = io.TextIOWrapper(io.BytesIO(payload['stdin'].encode()))
scope = {'_safe_invocation_json': json.dumps(payload['invocation']), '_safe_runtime_mount': sys.prefix}
with patch('builtins.open', open_file), patch('pkgutil.get_importer', return_value=None), patch.object(importlib.machinery.PathFinder, 'find_spec', find_spec):
 exec(compile(payload['program'], '<exec>', 'exec'), scope)
raise SystemExit(scope['_safe_exit'])
`], {
    input: JSON.stringify({program: pythonExecution, invocation: {args, env, command: 'python3'}, stdin: options.stdin ?? '', files: options.files ?? {}}),
    encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(result.error);
  return {status: result.status, stdout: result.stdout, stderr: result.stderr};
}

for (const option of ['--help', '--help-env', '--help-xoptions', '--help-all']) {
  test(`${option} reports supported options without executing input`, () => {
    const result = execute([option, '-z'], {stdin: 'raise RuntimeError("must not run")', env: {PYTHONHOME: '/missing'}});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.ok(result.stdout.includes(option === '--help-env' ? 'PYTHONHOME' : option === '--help-xoptions' ? 'tracemalloc' : 'usage:'));
    if (option === '--help-all') {
      assert.ok(result.stdout.includes('PYTHONHOME'));
      assert.ok(result.stdout.includes('tracemalloc'));
    }
  });
}

for (const [args, stdin, files, stdout, status] of [
  [['-x', '/virtual/script.py', 'arg'], '', {'/virtual/script.py': 'not Python\nimport sys; print(sys.argv)\n'}, "['/virtual/script.py', 'arg']\n", 0],
  [['-x', '-'], 'not Python\nprint(42)\n', {}, '42\n', 0],
  [['-x'], 'not Python\nprint(42)\n', {}, '42\n', 0],
  [['-x', '-c', 'print(42)'], '', {}, '42\n', 0],
  [['-x', '-'], 'one line only', {}, '', 0],
  [['-x', '-'], 'not Python\nraise ValueError("line two")\n', {}, '', 1],
  [['-', '-x'], 'print(42)\n', {}, '42\n', 0],
  [['/virtual/script.py'], '', {'/virtual/script.py': 'print(42)\n'}, '42\n', 0],
] as const) {
  test(`first-line skipping preserves execution boundaries: ${JSON.stringify(args)} ${status}`, () => {
    const result = execute([...args], {stdin, files});
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout, stdout);
    if (status === 0) assert.equal(result.stderr, '');
    else assert.match(result.stderr, /File "<stdin>", line 2/);
  });
}

for (const [option, code, output] of [
  ['tracemalloc=5', 'import tracemalloc; print(tracemalloc.is_tracing(), tracemalloc.get_traceback_limit())', 'True 5\n'],
  ['pycache_prefix=/cache', 'import sys; print(sys.pycache_prefix)', '/cache\n'],
  ['unknown=value', 'import sys; print(sys._xoptions["unknown"])', 'value\n'],
  ['utf8', 'import sys; print(sys.flags.utf8_mode)', '1\n'],
]) {
  test(`CPython applies -X ${option}`, () => {
    assert.deepEqual(execute(['-X', option!, '-c', code!]), {status: 0, stdout: output, stderr: ''});
  });
}

for (const home of ['/virtual/python', '/virtual/python:/virtual/native']) {
  test(`PYTHONHOME selects virtual installation prefixes: ${home}`, () => {
    const result = execute(['-c', 'import sys,json; print(json.dumps([sys.prefix,sys.exec_prefix,sys.base_prefix,sys.base_exec_prefix,sys.path]))'], {env: {PYTHONHOME: home, PYTHONPATH: '/extra'}, files: {'/virtual/python/lib/pythonVERSION/encodings/__init__.py': ''}});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const [prefix, execPrefix, basePrefix, baseExecPrefix, paths] = JSON.parse(result.stdout);
    assert.equal(prefix, '/virtual/python');
    assert.equal(execPrefix, home.includes(':') ? '/virtual/native' : prefix);
    assert.equal(basePrefix, prefix);
    assert.equal(baseExecPrefix, execPrefix);
    assert.deepEqual(paths.slice(0, 2), ['', '/extra']);
    assert.ok(paths.some((path: string) => path.startsWith(prefix + '/lib/python') && path.endsWith('.zip')));
    assert.ok(paths.some((path: string) => path.startsWith(execPrefix + '/lib/python') && path.endsWith('/lib-dynload')));
    assert.ok(paths.every((path: string) => path === '' || path === '/extra' || path.startsWith('/virtual/')));
  });
}

for (const flag of ['-E', '-I']) {
  test(`${flag} ignores PYTHONHOME and PYTHONPATH`, () => {
    const result = execute([flag, '-c', 'import sys; print(sys.prefix.startswith("/virtual"), any(p.startswith("/virtual") for p in sys.path))'], {env: {PYTHONHOME: '/virtual/python', PYTHONPATH: '/virtual/extra'}});
    assert.deepEqual(result, {status: 0, stdout: 'False False\n', stderr: ''});
  });
}

test('an unavailable PYTHONHOME fails before guest code executes', () => {
  const result = execute(['-c', 'print("must not run")'], {env: {PYTHONHOME: '/missing-python-home'}});
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /No module named 'encodings'/);
});


test('PYTHONHOME updates preloaded installation metadata', () => {
  const result = execute(['-c', 'import sys,sysconfig; print(sys._stdlib_dir == sys.prefix + "/lib/python" + sysconfig.get_python_version(), sysconfig._BASE_PREFIX == sys.prefix, sysconfig._BASE_EXEC_PREFIX == sys.exec_prefix)'], {
    env: {PYTHONHOME: '/virtual/python:/virtual/native'},
    files: {'/virtual/python/lib/pythonVERSION/encodings/__init__.py': ''},
  });
  assert.deepEqual(result, {status: 0, stdout: 'True True True\n', stderr: ''});
});
