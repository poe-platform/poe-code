import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPythonExecutorCommands, createPythonJspiExecutor, createPythonJspiTrampoline, createPythonJspiNativeCall, createPythonJspiStatResult, createPythonShellCapability, createPythonSubprocessCapability } from './executor.js';
import { preparePythonJspiSource } from './jspi-source.js';

test('real Python run, check_output, Popen and poe_shell share invocation capacity', async () => {
  const root = new URL('.', import.meta.resolve('pyodide'));
  const glueURL = new URL('pyodide.asm.mjs', root);
  const source = preparePythonJspiSource(await readFile(glueURL, 'utf8')).replaceAll('import.meta.url', JSON.stringify(glueURL.href));
  const { loadPyodide } = await import(new URL('pyodide.mjs', root).href);
  const { default:createPyodideModule } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const [trampoline,nativeCall,statResult] = await Promise.all([
    createPythonJspiTrampoline(),createPythonJspiNativeCall(),createPythonJspiStatResult(),
  ].map(bytes => WebAssembly.compile(bytes)));
  const fs = createMemoryFuseFileSystem();
  const command = createPythonExecutorCommands({
    createExecutor:() => createPythonJspiExecutor({trampoline,nativeCall,statResult,async loadRuntime(configuration) {
      return loadPyodide({indexURL:fileURLToPath(root),jsglobals:configuration.jsglobals,args:configuration.args,
        env:configuration.env,stdin:() => null,stdout:() => {},stderr:() => {},enableRunUntilComplete:false,
        async createPyodideModule(settings:any) {
          const instantiate = settings.instantiateWasm;
          const module = await createPyodideModule({...settings,instantiateWasm(imports:any,receive:any) {
            configuration.bindImports(imports);
            return instantiate(imports,(instance:any,compiled:any) => {configuration.bindInstance(instance);receive(instance,compiled);});
          }});
          configuration.bindScheduler(module.API);
          return module;
        },
      });
    }}),
    createCapabilities:context => ({
      subprocess:createPythonSubprocessCapability(context,{maxChildren:2}),
      shell:createPythonShellCapability(context,{maxConcurrentCalls:2}),
    }),
  })[0]!;
  const launched:string[] = [];
  let stderr = '';
  try {
    const result = await command.execute({command:'python',args:['-c',String.raw`
import asyncio, errno, subprocess
from poe_shell import Client, ShellError

def denied_subprocesses():
    for operation in (subprocess.run, subprocess.check_output, subprocess.Popen):
        try:
            operation(['rejected'])
        except BlockingIOError as error:
            assert error.errno == errno.EAGAIN
        else:
            raise AssertionError('subprocess exceeded shared capacity')

async def main():
    first = subprocess.Popen(['hold'])
    assert subprocess.run(['echo'], capture_output=True).stdout == b'ok'
    assert subprocess.check_output(['echo']) == b'ok'
    second = subprocess.Popen(['hold'])
    denied_subprocesses()
    async with Client() as client:
        try:
            await client.run(['rejected'])
        except ShellError:
            pass
        else:
            raise AssertionError('poe_shell.run exceeded shared capacity')
        async with client.stream(['rejected']) as stream:
            try:
                await anext(stream)
            except ShellError:
                pass
            else:
                raise AssertionError('poe_shell.stream exceeded shared capacity')
        second.kill()
        assert second.wait() == -9
        assert (await client.run(['echo'])).stdout == b'ok'
        async with client.stream(['stream']) as stream:
            assert (await anext(stream)).data == b'ok'
            denied_subprocesses()
        assert subprocess.check_output(['echo']) == b'ok'
        first.kill()
        assert first.wait() == -9
        assert (await client.run(['echo'])).stdout == b'ok'
asyncio.run(main())
`],cwd:'/',env:{PATH:'/bin'},fs,executionScope:{},signal:AbortSignal.timeout(10000),
      stdin:{async *[Symbol.asyncIterator]() {}},stdout:{async write() {}},
      stderr:{async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      commandDiscovery:{isExecutable:() => true},
      async invoke(name,_args,options) {
        const command = name.slice(name.lastIndexOf('/') + 1);
        launched.push(command);
        if (command === 'echo' || command === 'stream') await options!.stdout!.write(new TextEncoder().encode('ok'));
        if (command === 'hold' || command === 'stream') await new Promise<void>((resolve,reject) => {
          const aborted = () => reject(options!.signal!.reason);
          options!.signal!.addEventListener('abort',aborted,{once:true});
          if (options!.signal!.aborted) aborted();
        });
        return {exitCode:0};
      },
    });
    assert.equal(result.exitCode,0,stderr);
    assert.equal(stderr,'');
    assert.deepEqual(launched,['hold','echo','echo','hold','echo','stream','echo','echo']);
  } finally { await fs.destroy(); }
});
