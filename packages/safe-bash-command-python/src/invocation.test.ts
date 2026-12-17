import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePythonInvocation, PythonInvocationError } from "./invocation.js";

for (const [args, expected] of [
  [['-BOOu', '-E', '-P', '-c', 'pass', '-I'], ['-B', '-O', '-O', '-u', '-E', '-P']],
  [['-Imhttp.server', '-O'], ['-I']],
  [['-Werror', '-W', 'ignore::UserWarning', 'script.py', '-O'], []],
  [['--', '-O'], []], [['-', '-O'], []], [[], []],
  [['-B', '--help', '-i'], ['-B']], [['-OVV'], ['-O']],
  [['-bsdvqRS', '-cpass'], ['-b', '-s', '-d', '-v', '-q', '-R', '-S']],
] as const) {
  test(`startup arguments stop at the execution boundary: ${JSON.stringify(args)}`, () => {
    assert.deepEqual(parsePythonInvocation(args, {}).startupArgs, [...expected, '-c', '']);
  });
}

for (const option of ['utf8', 'utf8=0', 'utf8=1', 'dev', 'warn_default_encoding', 'int_max_str_digits=0', 'int_max_str_digits=640', 'tracemalloc', 'tracemalloc=5', 'importtime', 'pycache_prefix=/cache', 'no_debug_ranges', 'unknown', 'utf8=2', 'dev=no']) {
  test(`explicit -X setting ${option} reaches native startup`, () => {
    assert.deepEqual(parsePythonInvocation(['-X', option, '-c', 'pass'], {}).startupArgs, ['-X', option, '-c', '']);
    assert.deepEqual(parsePythonInvocation(['-X' + option, '-c', 'pass'], {}).startupArgs, ['-X', option, '-c', '']);
  });
}

for (const args of [['-i'], ['-t'], ['-z'], ['--bad'], ['-W'], ['-X'], ['-c'], ['-m']]) {
  test(`unsupported or incomplete invocation fails explicitly: ${JSON.stringify(args)}`, () => {
    assert.throws(() => parsePythonInvocation(args, {}), PythonInvocationError);
  });
}

test('environment is independently copied for runtime initialization', () => {
  const env = { EXAMPLE: 'value' };
  const parsed = parsePythonInvocation(['-E', '-c', 'pass'], env);
  env.EXAMPLE = 'changed';
  assert.deepEqual(parsed.env, { EXAMPLE: 'value', PYTHONINSPECT: '' });
});

test('canonical path environment is deferred until the filesystem is mounted', () => {
  assert.deepEqual(parsePythonInvocation([], {PYTHONPATH:'/work', PYTHONWARNINGS:'error', OTHER:'yes'}).env, {OTHER:'yes', PYTHONINSPECT:''});
});

for (const variable of ['PYTHONINSPECT']) {
  test(`${variable} fails explicitly unless native environment handling is disabled`, () => {
    assert.throws(() => parsePythonInvocation(['-c', 'pass'], { [variable]: 'enabled' }), PythonInvocationError);
    assert.doesNotThrow(() => parsePythonInvocation(['-E', '-c', 'pass'], { [variable]: 'enabled' }));
    assert.doesNotThrow(() => parsePythonInvocation(['-I', '-c', 'pass'], { [variable]: 'enabled' }));
    assert.doesNotThrow(() => parsePythonInvocation(['-c', 'pass'], { [variable]: '' }));
  });
}

test('startup suppresses the Pyodide default interactive inspect mode', () => {
  assert.equal(parsePythonInvocation([], {}).env.PYTHONINSPECT, '');
  assert.equal(parsePythonInvocation(['-I'], { PYTHONINSPECT: '1' }).env.PYTHONINSPECT, '');
});

for (const value of ['+640', '-0', ' 640', '\t+640']) {
  test(`native signed decimal -X value is accepted: ${JSON.stringify(value)}`, () => {
    assert.deepEqual(parsePythonInvocation(['-X', 'int_max_str_digits=' + value], {}).startupArgs, ['-X', 'int_max_str_digits=' + value, '-c', '']);
  });
}

test('version flags continue option validation and preserve subsequent startup flags', () => {
  assert.throws(() => parsePythonInvocation(['-V', '-z'], {}), PythonInvocationError);
  assert.throws(() => parsePythonInvocation(['--version', '-c'], {}), PythonInvocationError);
  assert.deepEqual(parsePythonInvocation(['-VqV', '-O'], {}).startupArgs, ['-q', '-O', '-c', '']);
});

for (const args of [['--help'], ['--help-all'], ['--help-env'], ['--help-xoptions'], ['-BhOi'], ['--version'], ['-VV'], ['-V', '-c', 'pass']]) {
  test(`informational invocation ignores execution-only environment restrictions: ${JSON.stringify(args)}`, () => {
    const parsed = parsePythonInvocation(args, { PYTHONHOME: '/unavailable', PYTHONINSPECT: '1' });
    assert.equal(parsed.env.PYTHONHOME, undefined);
    assert.equal(parsed.env.PYTHONINSPECT, '');
  });
}

for (const args of [['--', '--help'], ['-', '--version'], ['script.py', '-h'], ['-c', 'pass', '-V'], ['-m', 'module', '--help'], ['-W', '--help', '-c', 'pass']]) {
  test(`guest arguments and option operands do not enable informational mode: ${JSON.stringify(args)}`, () => {
    assert.throws(() => parsePythonInvocation(args, { PYTHONINSPECT: '1' }), PythonInvocationError);
  });
}

test('module dispatch shares native option boundaries and suppresses informational execution', () => {
  for (const args of [['-m', 'pip', 'install', 'fixture'], ['-Bmpip', 'install', 'fixture']]) {
    assert.deepEqual(parsePythonInvocation(args, {}).module, {name:'pip', args:['install','fixture']});
  }
  for (const args of [['-c', '-m pip'], ['script.py', '-m', 'pip'], ['--', '-m', 'pip'], ['-W', '-m', 'file.py'], ['-V', '-m', 'pip'], ['--version', '-mpip'], ['-h', '-mpip']]) {
    assert.equal(parsePythonInvocation(args, {}).module, undefined);
  }
  assert.deepEqual(parsePythonInvocation(['-m', 'other', '-m', 'pip'], {}).module, {name:'other',args:['-m','pip']});
});

for (const args of [['-x', 'script.py'], ['-Bx', '-'], ['-x', '-c', 'pass']]) {
  test(`first-line skipping reaches the guest launcher: ${JSON.stringify(args)}`, () => {
    assert.deepEqual(parsePythonInvocation(args, {}).startupArgs, args.includes('-Bx') ? ['-B', '-c', ''] : ['-c', '']);
  });
}

test('PYTHONHOME is deferred until canonical storage is mounted', () => {
  const env = { PYTHONHOME: '/virtual/prefix:/virtual/exec-prefix' };
  assert.deepEqual(parsePythonInvocation(['-c', 'pass'], env).env, { PYTHONINSPECT: '' });
  assert.equal(env.PYTHONHOME, '/virtual/prefix:/virtual/exec-prefix');
});
