import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { builtinModules, createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile, symlinkFusePath, mkdirFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

test('TypeScript Node entry transpiles virtual source and follows filesystem aliases',async()=>{
  const {outputFiles}=await build({
    stdin:{contents:'module.exports=require("typescript")',resolveDir:fileURLToPath(new URL('..',import.meta.url))},
    bundle:true,write:false,format:'cjs',platform:'node',target:'es2022',minify:true,
    external:[...builtinModules,'node:*'],
  });
  const fs=createMemoryFuseFileSystem();let stderr='';
  try{
    await writeFuseFile(fs,'/input.ts',new TextEncoder().encode(`export const square = (x: number): number => x*x;\nexport const payload = ${JSON.stringify('x'.repeat(70000))};`));
    await symlinkFusePath(fs,'/input.ts','/alias.ts');
    const result=await createNodeCommand({libraries:[{typescript:async()=>({source:outputFiles[0]!.text,names:[]})}]}).execute({
      command:'node',args:['--input-type=module','-e',`
        import ts from 'typescript';
        if(ts.sys.realpath('/alias.ts')!=='/input.ts')throw new Error('virtual realpath');
        const source=ts.sys.readFile('/alias.ts');
        const result=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,sourceMap:true},fileName:'/input.ts',reportDiagnostics:true});
        if(result.diagnostics.length)throw new Error('transpile diagnostics');
        ts.sys.writeFile('/output.mjs',result.outputText);
        ts.sys.writeFile('/output.mjs.map',result.sourceMapText);
        const compiled=await import('/output.mjs');
        if(compiled.square(7)!==49 || compiled.payload.length!==70000)throw new Error('transpiled execution');
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),stdout:{async write(){}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.match(new TextDecoder().decode(await readFuseFile(fs,'/output.mjs')),/export const square = \(x\) => x \* x/);
    const map=JSON.parse(new TextDecoder().decode(await readFuseFile(fs,'/output.mjs.map')));
    assert.deepEqual(map.sources,['input.ts']);
    assert.equal(map.version,3);
  }finally{await fs.destroy();}
});


for (const invalid of [false, true]) test(`TypeScript discovers a virtual project and ${invalid ? 'refuses emission after a semantic error' : 'type-checks, emits and executes it'}`, async () => {
  const { outputFiles } = await build({
    stdin: { contents: 'module.exports=require("typescript")', resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2022', minify: true,
    external: [...builtinModules, 'node:*'],
  });
  const libraryDirectory = dirname(createRequire(import.meta.url).resolve('typescript'));
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    await mkdirFusePath(fs, '/project/src', { recursive: true });
    for (const name of await readdir(libraryDirectory)) if (name.startsWith('lib.') && name.endsWith('.d.ts')) {
      await writeFuseFile(fs, '/project/' + name, await readFile(libraryDirectory + '/' + name));
    }
    for (const [name, text] of Object.entries({
      '/project/tsconfig.json': JSON.stringify({ compilerOptions: {
        target: 'es2022', module: 'es2022', lib: ['es2022'], strict: true, skipLibCheck: true,
        declaration: true, sourceMap: true, outDir: 'dist', noEmitOnError: true,
      }, include: ['src/**/*.ts'] }),
      '/project/src/values.ts': 'export const values: number[] = [1,2,3];' + (invalid ? 'export const label: string = 42;' : ''),
      '/project/src/main.ts': 'import {values} from "./values.js"; export const total = values.reduce((sum,value)=>sum+value,0);',
    })) await writeFuseFile(fs, name, new TextEncoder().encode(text));
    const result = await createNodeCommand({
      libraries: [{ typescript: async () => ({ source: outputFiles[0]!.text, names: [] }) }],
      limits: { operations: 10000, timeoutMs: 15000 },
    }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        const ts=require('typescript'),fs=require('fs');
        const config=ts.readConfigFile('/project/tsconfig.json',ts.sys.readFile);
        const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,'/project');
        if(parsed.errors.length || parsed.fileNames.length!==2)throw new Error('project discovery failed');
        const program=ts.createProgram(parsed.fileNames,parsed.options);
        const diagnostics=ts.getPreEmitDiagnostics(program);
        if(${invalid}) {
          if(diagnostics.length!==1 || diagnostics[0].code!==2322)throw new Error('expected semantic diagnostic');
          if(!program.emit().emitSkipped || fs.existsSync('/project/dist'))throw new Error('invalid project was emitted');
        } else {
          if(diagnostics.length)throw new Error(ts.flattenDiagnosticMessageText(diagnostics[0].messageText,'\\n'));
          if(program.emit().emitSkipped)throw new Error('valid project was not emitted');
          if((await import('/project/dist/main.js')).total!==6)throw new Error('compiled project failed');
        }
      `], fs, cwd: '/project', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    if (!invalid) {
      assert.match(new TextDecoder().decode(await readFuseFile(fs, '/project/dist/main.d.ts')), /export declare const total: number;/);
      const map = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, '/project/dist/main.js.map')));
      assert.deepEqual(map.sources, ['../src/main.ts']);
      assert.equal(map.version, 3);
    }
  } finally { await fs.destroy(); }
});
