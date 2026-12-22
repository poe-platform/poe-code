import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createPythonSubprocessCapability } from './subprocess-capability.js';
import { pythonSubprocessModule } from './subprocess-module.js';

test('capture reservations share capacity across children and release the offending blocked writer', {timeout:5000}, async () => {
  const signal = new AbortController().signal;
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  const context = {command:'python',args:[],signal, cwd:'/', env:{PATH:'/bin'}, executionScope:{}, fs,
    commandDiscovery:{isExecutable:()=>true},
    stdin:{async *[Symbol.asyncIterator]() {}}, stdout:{async write() {}}, stderr:{async write() {}},
    memoryBudget:{reserve(bytes:number) {reserved+=bytes;return ()=>{reserved-=bytes;};}},
    async invoke(_name,_args,options) {
      for (;;) { options!.signal!.throwIfAborted(); await options!.stdout!.write(new Uint8Array(16)); }
    },
  } as CommandContext;
  const capability = createPythonSubprocessCapability(context,{maxChildren:2,maxTransferBytes:4,maxCaptureBytes:8});
  const call = (request:any) => capability.call!(request,{signal}) as Promise<any>;
  try {
    const a = await call({op:'spawn',argv:['tool'],stdout:'pipe'});
    const b = await call({op:'spawn',argv:['tool'],stdout:'pipe'});
    await call({op:'capture',pid:a.pid,bytes:5});
    await call({op:'capture',pid:b.pid,bytes:3});
    const failed = await call({op:'capture',pid:b.pid,bytes:1});
    assert.equal(failed.error.code,'CAPTURE_LIMIT');
    assert.match(failed.error.message,/8 bytes/);
    assert.equal(reserved,32);
    const c = await call({op:'spawn',argv:['tool'],stdout:'pipe'});
    await call({op:'capture',pid:c.pid,bytes:3});
    await call({op:'release',pid:a.pid});
    await call({op:'capture',pid:c.pid,bytes:5});
    await call({op:'release',pid:c.pid});
    assert.equal(reserved,0);
  } finally { await capability.close!(); await fs.destroy(); }
});

for (const mode of ['run','check_output','communicate','text','stream','decode','write-failure']) {
  test(`Python ${mode} bounds capture while allowing direct streaming`, () => {
    const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3',['-B','-c',`
import sys, types, os, math, subprocess
active = {}
next_pid = 0
def call(capability, request):
    global next_pid
    op = request['op']
    if op == 'available': return True
    if op == 'spawn':
        next_pid += 1
        active[next_pid] = dict(reads=0, captured=0)
        return dict(pid=next_pid, chunkSize=4, captureLimited=True)
    pid = request['pid']
    child = active[pid]
    if op == 'capture':
        if request['bytes'] > 8 - sum(p['captured'] for p in active.values()):
            del active[pid]
            return dict(error=dict(code='CAPTURE_LIMIT', message='Python subprocess capture limit exceeded (8 bytes)'))
        child['captured'] += request['bytes']
        return None
    if op == 'read':
        child['reads'] += 1
        if mode == 'decode' and child['reads'] == 2: return [255]
        return list(b'abcd') if child['reads'] <= 3 else []
    if op == 'exchange':
        child['reads'] += 1
        return dict(written=0, stdout=list(b'abcd'), stderr=list(b'efgh'), returncode=None, done=False, timeout=False)
    if op == 'wait': return dict(returncode=0)
    if op == 'close': return None
    if op == 'release': del active[pid]; return None
    raise AssertionError(op)
host = types.ModuleType('safe_host')
host.call, host.HostError = call, RuntimeError
sys.modules['safe_host'] = host
exec(${JSON.stringify(pythonSubprocessModule)})
subprocess.Popen = _Popen
mode = ${JSON.stringify(mode)}
if mode == 'stream':
    child = subprocess.Popen(['tool'], stdout=subprocess.PIPE)
    assert sum(len(chunk) for chunk in iter(lambda: child.stdout.read(4), b'')) == 12
    child.stdout.close()
    assert child.wait() == 0
elif mode == 'decode':
    child = _Popen(['tool'], stdout=subprocess.PIPE, text=True)
    try: child.communicate()
    except UnicodeDecodeError: pass
    else: raise AssertionError('invalid text was decoded')
elif mode == 'write-failure':
    class Output:
        def fileno(self): return 1
    child = _Popen(['tool'], stdout=subprocess.PIPE, stderr=Output())
    def broken_write(descriptor, data): raise BrokenPipeError('closed output')
    os.write = broken_write
    try: child.communicate()
    except BrokenPipeError: pass
    else: raise AssertionError('output failure was swallowed')
else:
    try:
        if mode == 'run': subprocess.run(['tool'], capture_output=True)
        elif mode == 'check_output': subprocess.check_output(['tool'])
        else:
            child = subprocess.Popen(['tool'], stdout=subprocess.PIPE, text=mode=='text')
            child.communicate()
    except subprocess.CaptureLimitExceeded as error:
        assert '8 bytes' in str(error)
    else: raise AssertionError('capture was unbounded')
assert not active, active
`],{encoding:'utf8',timeout:5000});
    assert.equal(result.status,0,result.stderr);
  });
}

test('timeout partial capture remains reserved across children and retry releases it', () => {
  const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3',['-B','-c',`
import sys, types, os, math, subprocess
active = {}
next_pid = 0
def call(capability, request):
    global next_pid
    op = request['op']
    if op == 'available': return True
    if op == 'spawn':
        next_pid += 1
        active[next_pid] = dict(round=0, captured=0)
        return dict(pid=next_pid, chunkSize=4, captureLimited=True)
    pid = request['pid']
    child = active[pid]
    if op == 'capture':
        if request['bytes'] > 8 - sum(p['captured'] for p in active.values()):
            del active[pid]
            return dict(error=dict(code='CAPTURE_LIMIT', message='Python subprocess capture limit exceeded (8 bytes)'))
        child['captured'] += request['bytes']
        return None
    if op == 'exchange':
        child['round'] += 1
        partial = pid == 1 and child['round'] == 1
        return dict(written=0, stdout=list(b'abcd' if partial else b'e'), stderr=list(b'xy' if partial else b'z'),
                    returncode=None if partial else 0, done=not partial, timeout=partial)
    if op == 'close': return None
    if op == 'release': del active[pid]; return None
    raise AssertionError(op)
host = types.ModuleType('safe_host')
host.call, host.HostError = call, RuntimeError
sys.modules['safe_host'] = host
exec(${JSON.stringify(pythonSubprocessModule)})
first = _Popen(['tool'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
try: first.communicate(timeout=1)
except subprocess.TimeoutExpired as error:
    assert error.output == b'abcd' and error.stderr == b'xy'
else: raise AssertionError('expected timeout')
assert active[first.pid]['captured'] == 6
try: first.communicate(input=b'new')
except ValueError: pass
else: raise AssertionError('retry accepted new input')
assert active[first.pid]['captured'] == 6
second = _Popen(['tool'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
assert second.communicate() == (b'e',b'z')
assert active[first.pid]['captured'] == 6
# Exactly the remaining two bytes still fit on retry.
assert first.communicate() == ('abcde','xyz')
assert first.communicate() == ('abcde','xyz')
assert not active
third = _Popen(['tool'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
assert third.communicate() == (b'e',b'z')
assert not active
`],{encoding:'utf8',timeout:5000});
  assert.equal(result.status,0,result.stderr);
});
