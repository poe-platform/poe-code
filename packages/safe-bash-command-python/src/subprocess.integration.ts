import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createPythonExecutorCommands,createPythonSubprocessCapability,createPythonShellCapability} from './executor.js';
import {createPythonJspiExecutor} from './jspi.js';
import {createPythonJspiTrampoline,createPythonJspiNativeCall,createPythonJspiStatResult} from './jspi-trampoline.js';
import {createMemoryFuseFileSystem,readFuseFile} from '@poe-code/safe-fs/core';

// Optional real-interpreter check: PYODIDE_MODULE_URL=file:///.../pyodide.mjs bun test ./src/subprocess.integration.ts
const runtimeModuleURL = process.env.PYODIDE_MODULE_URL;
if (!runtimeModuleURL) throw new Error('Set PYODIDE_MODULE_URL to Pyodide 314.0.6');
const root = new URL('.', runtimeModuleURL).href;
const {loadPyodide}=await import(root+'pyodide.mjs');
const {default:createPyodideModule}=await import(root+'pyodide.asm.mjs');
const [trampoline,nativeCall,statResult]=await Promise.all([createPythonJspiTrampoline(),createPythonJspiNativeCall(),createPythonJspiStatResult()].map(b=>WebAssembly.compile(b)));
const fs=createMemoryFuseFileSystem();
const commands=(mode: string)=>createPythonExecutorCommands({createExecutor:()=>createPythonJspiExecutor({trampoline,nativeCall,statResult,async loadRuntime(configuration){
  return await loadPyodide({indexURL:fileURLToPath(root),jsglobals:configuration.jsglobals,args:configuration.args,env:configuration.env,stdin:()=>null,stdout:()=>{},stderr:()=>{},enableRunUntilComplete:false,
    async createPyodideModule(settings: any){const instantiate=settings.instantiateWasm;const module=await createPyodideModule({...settings,instantiateWasm(imports: any,receive: any){configuration.bindImports(imports);return instantiate(imports,(instance: any,compiled: any)=>{configuration.bindInstance(instance);receive(instance,compiled);});}});configuration.bindScheduler(module.API);return module;}});
}}),createCapabilities:context=>mode==='subprocess'?{subprocess:createPythonSubprocessCapability(context,{maxChildren:4,maxCaptureBytes:4*1024*1024})}:mode==='shell'?{shell:createPythonShellCapability(context)}:{}})[0]!;

const redirected = String.raw`
import subprocess, io
with open('stdout.log', 'wb') as out, open('stderr.log', 'wb') as err:
    result = subprocess.run(['printf', 'ok'], stdout=out, stderr=err, check=True)
    assert result.stdout is result.stderr is None
    assert not out.closed and not err.closed
assert open('stdout.log', 'rb').read() == b'ok'
with open('stdout.log', 'r+b') as out, open('stderr.log', 'wb') as err:
    out.seek(1)
    subprocess.run(['binary'], stdout=out, stderr=err, text=True, encoding='ascii', check=True)
    assert out.tell() == 4 and err.tell() == 1
assert open('stdout.log', 'rb').read() == b'o\xff\0*'
assert open('stderr.log', 'rb').read() == b'e'
with open('stdout.log', 'ab') as out:
    out.seek(0)
    subprocess.run(['binary'], stdout=out, stderr=out, check=True)
    assert not out.closed
assert open('stdout.log', 'rb').read() == b'o\xff\0*\xff\0*e'
with open('stdout.log', 'wb') as out:
    subprocess.run(['binary'], stdout=out, stderr=subprocess.STDOUT, check=True)
assert open('stdout.log', 'rb').read() == b'\xff\0*e'
with open('stdout.log', 'w', encoding='ascii') as out:
    subprocess.run(['binary'], stdout=out, stderr=subprocess.DEVNULL, check=True)
assert open('stdout.log', 'rb').read() == b'\xff\0*'
with open('stdout.log', 'wb') as out:
    try: subprocess.run(['delay'], stdout=out, stderr=subprocess.PIPE, timeout=0.05)
    except subprocess.TimeoutExpired as error:
        assert error.output is None
        assert error.stderr == b'e'
    else: raise AssertionError('timeout did not fire')
    assert not out.closed
assert open('stdout.log', 'rb').read() == b'partial'
for out in [out, io.BytesIO()]:
    try: subprocess.run(['printf', 'bad'], stdout=out)
    except (ValueError, OSError): pass
    else: raise AssertionError('invalid output accepted')
    out.close()
with open('stdout.log', 'rb') as out:
    assert subprocess.run(['true'], stdout=out, stderr=out, check=True).returncode == 0
    assert subprocess.run(['printf', 'bad'], stdout=out).returncode == 1
    try: subprocess.run(['binary'], stderr=out, stdout=subprocess.DEVNULL, check=True)
    except subprocess.CalledProcessError as error: assert error.returncode == 1
    else: raise AssertionError('write to read-only output succeeded')
print('file redirection ok')
`;

for(const mode of ['disabled','shell','subprocess'])test('real CPython virtual subprocess: '+mode,async()=>{
let stdout='',stderr='';
const code=mode==='subprocess'?redirected+String.raw`import subprocess
p = subprocess.Popen(['echo','hello'], stdout=subprocess.PIPE)
assert p.communicate() == (b'hello\n',None)
assert p.returncode == 0
print('echo ok')
p = subprocess.Popen(['cat'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
data = bytes(range(256))*8192
assert p.communicate(data) == (data,data)
print('large bidirectional ok')
p = subprocess.Popen(['sleep'], stdout=subprocess.PIPE)
try:
    p.communicate(timeout=0.01)
    assert False
except subprocess.TimeoutExpired:
    p.kill()
    assert p.communicate() == (b'',None)
assert p.returncode == -9
print('timeout kill drain ok')
p1 = subprocess.Popen(['sleep'])
p2 = subprocess.Popen(['echo','second'], stdout=subprocess.PIPE)
assert p2.communicate()[0] == b'second\n'
assert p1.poll() is None
p1.terminate()
assert p1.wait() == -15
print('concurrency ok')
with subprocess.Popen(['cat'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=0) as p:
    p.stdin.write('héllo\n')
    p.stdin.close()
    assert p.stdout.read() == 'héllo\nhéllo\n'
    assert p.wait() == 0
print('pipes text merge context ok')
try:
    subprocess.Popen(['missing'])
    assert False
except FileNotFoundError:
    pass
for action in [lambda: subprocess.run(['burst'], capture_output=True),
               lambda: subprocess.check_output(['burst']),
               lambda: subprocess.Popen(['burst'], stdout=subprocess.PIPE, text=True).communicate()]:
    try: action()
    except subprocess.CaptureLimitExceeded as error:
        assert '4194304 bytes' in str(error)
    else: raise AssertionError('capture limit did not fire')
    assert subprocess.check_output(['echo', 'recovered']) == b'recovered\n'
with subprocess.Popen(['burst'], stdout=subprocess.PIPE) as p:
    assert sum(len(chunk) for chunk in iter(lambda: p.stdout.read(16384), b'')) == 4*1024*1024+1
print('capture cleanup and larger streaming ok')
print('launch failure ok')
`:mode==='shell'?redirected:`import subprocess
try:
    subprocess.Popen(['echo', 'must not run'])
    raise AssertionError('subprocess enabled by default')
except NotImplementedError:
    print('disabled')
`;
const result=await commands(mode).execute({command:'python',args:['-c',code],cwd:'/',env:{PATH:'/bin'},fs,executionScope:{},signal:AbortSignal.timeout(30000),stdin:{async *[Symbol.asyncIterator](){}},stdout:{async write(b){stdout+=new TextDecoder().decode(b);}},stderr:{async write(b){stderr+=new TextDecoder().decode(b);}},commandDiscovery:{isExecutable:p=>['echo','cat','sleep','printf','binary','delay','true','burst'].includes(p.slice(5))},async invoke(name,args,options){
 name=name.startsWith('/bin/')?name.slice(5):name;
 if(name==='burst'){await options!.stdout!.write(new Uint8Array(4*1024*1024+1).fill(65));return {exitCode:0};}
 if(name==='true')return {exitCode:0};
 if(name==='printf'){await options!.stdout!.write(new TextEncoder().encode(args[0]));return {exitCode:0};}
 if(name==='binary'){await options!.stdout!.write(Uint8Array.of(255,0,42));await options!.stderr!.write(Uint8Array.of(101));return {exitCode:0};}
 if(name==='delay'){await options!.stdout!.write(new TextEncoder().encode('partial'));await options!.stderr!.write(Uint8Array.of(101));}
 if(name==='echo'){await options!.stdout!.write(new TextEncoder().encode(args.join(' ')+'\n'));return {exitCode:0};}
 if(name==='cat'){for await(const b of options!.stdin!){await options!.stdout!.write(b);await options!.stderr!.write(b);}return {exitCode:0};}
 await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,10000);options!.signal!.addEventListener('abort',()=>{clearTimeout(timer);reject(options!.signal!.reason);},{once:true});});return {exitCode:0};
}});

assert.equal(result.exitCode,0,stderr);
assert.equal(stderr,'');
assert.match(stdout,mode==='subprocess'?/launch failure ok/:mode==='shell'?/file redirection ok/:/disabled/);
});

for (const mode of ['shell', 'subprocess']) test('file redirection survives parent cancellation: ' + mode, async t => {
  const filesystem = createMemoryFuseFileSystem();
  t.after(() => filesystem.destroy());
  const controller = new AbortController();
  const reason = new Error('cancel the Python owner');
  const write = filesystem.write!.bind(filesystem);
  filesystem.write = async (...args) => {
    const count = await write(...args);
    if (new TextDecoder().decode(args[3]) === 'partial') controller.abort(reason);
    return count;
  };
  let cancelled = false;
  await assert.rejects(commands(mode).execute({
    command: 'python', args: ['-c', "import subprocess\nwith open('cancel.log', 'wb') as out: subprocess.run(['delay'], stdout=out)"],
    cwd: '/', env: { PATH: '/bin' }, fs: filesystem, executionScope: {}, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} }, stderr: { async write() {} },
    commandDiscovery: { isExecutable: name => name === '/bin/delay' },
    async invoke(_name, _args, options) {
      try {
        await options!.stdout!.write(new TextEncoder().encode('partial'));
        await new Promise<void>((_resolve, reject) => {
          const abort = () => reject(options!.signal!.reason);
          options!.signal!.addEventListener('abort', abort, { once: true });
          if (options!.signal!.aborted) abort();
        });
      } finally { cancelled = true; }
      return { exitCode: 0 };
    },
  }), error => error === reason);
  assert.ok(cancelled);
  assert.equal(new TextDecoder().decode(await readFuseFile(filesystem, '/cancel.log')), 'partial');
});
