import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile, symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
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
