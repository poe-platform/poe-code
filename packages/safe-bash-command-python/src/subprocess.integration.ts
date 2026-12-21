import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createPythonJspiExecutor, createPythonJspiTrampoline,createPythonJspiNativeCall,createPythonJspiStatResult,createPythonExecutorCommands,createPythonSubprocessCapability} from './executor.js';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';

// Optional real-interpreter check: PYODIDE_MODULE_URL=file:///.../pyodide.mjs bun test ./src/subprocess.integration.ts
const runtimeModuleURL = process.env.PYODIDE_MODULE_URL;
if (!runtimeModuleURL) throw new Error('Set PYODIDE_MODULE_URL to Pyodide 314.0.6');
const root = new URL('.', runtimeModuleURL).href;
const {loadPyodide}=await import(root+'pyodide.mjs');
const {default:createPyodideModule}=await import(root+'pyodide.asm.mjs');
const [trampoline,nativeCall,statResult]=await Promise.all([createPythonJspiTrampoline(),createPythonJspiNativeCall(),createPythonJspiStatResult()].map(b=>WebAssembly.compile(b)));
const fs=createMemoryFuseFileSystem();
const commands=(enabled: boolean)=>createPythonExecutorCommands({createExecutor:()=>createPythonJspiExecutor({trampoline,nativeCall,statResult,async loadRuntime(configuration){
  return await loadPyodide({indexURL:fileURLToPath(root),jsglobals:configuration.jsglobals,args:configuration.args,env:configuration.env,stdin:()=>null,stdout:()=>{},stderr:()=>{},enableRunUntilComplete:false,
    async createPyodideModule(settings: any){const instantiate=settings.instantiateWasm;const module=await createPyodideModule({...settings,instantiateWasm(imports: any,receive: any){configuration.bindImports(imports);return instantiate(imports,(instance: any,compiled: any)=>{configuration.bindInstance(instance);receive(instance,compiled);});}});configuration.bindScheduler(module.API);return module;}});
}}),createCapabilities:context=>enabled?{subprocess:createPythonSubprocessCapability(context,{maxChildren:4})}:{}})[0]!;

for(const enabled of [false,true])test('real CPython virtual subprocess opt-in: '+enabled,async()=>{
let stdout='',stderr='';
const code=enabled?String.raw`import subprocess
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
print('launch failure ok')
`:`import subprocess
try:
    subprocess.Popen(['echo', 'must not run'])
    raise AssertionError('subprocess enabled by default')
except NotImplementedError:
    print('disabled')
`;
const result=await commands(enabled).execute({command:'python',args:['-c',code],cwd:'/',env:{PATH:'/bin'},fs,executionScope:{},signal:AbortSignal.timeout(30000),stdin:{async *[Symbol.asyncIterator](){}},stdout:{async write(b){stdout+=new TextDecoder().decode(b);}},stderr:{async write(b){stderr+=new TextDecoder().decode(b);}},commandDiscovery:{isExecutable:p=>['/bin/echo','/bin/cat','/bin/sleep'].includes(p)},async invoke(name,args,options){
 if(name==='/bin/echo'){await options!.stdout!.write(new TextEncoder().encode(args.join(' ')+'\n'));return {exitCode:0};}
 if(name==='/bin/cat'){for await(const b of options!.stdin!){await options!.stdout!.write(b);await options!.stderr!.write(b);}return {exitCode:0};}
 await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,10000);options!.signal!.addEventListener('abort',()=>{clearTimeout(timer);reject(options!.signal!.reason);},{once:true});});return {exitCode:0};
}});

assert.equal(result.exitCode,0,stderr);
assert.equal(stderr,'');
assert.match(stdout,enabled?/launch failure ok/:/disabled/);
});
