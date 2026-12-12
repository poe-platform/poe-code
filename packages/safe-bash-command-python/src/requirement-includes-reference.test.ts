import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {createPythonPackageEnvironment} from './provisioning.js';

test('nested local requirement files match recorded pip ordering and relative includes',async()=>{
 const files:Record<string,string>={
  '/project/requirements.txt':'alpha==1\n-r nested/one.txt\n--requirement=nested/two.txt\n-rnested/one.txt\n--requirem=nested/one.txt\n--requiremen nested/two.txt\n-r nested/two.txt -r nested/one.txt\nomega==2',
  '/project/nested/one.txt':'beta==3\n--requirement "more packages.txt"',
  '/project/nested/two.txt':'delta==5',
  '/project/nested/more packages.txt':'gamma==4',
 };
 // Recorded from pip 21.2.4 on CPython 3.11.14.
 const expected=["alpha==1","beta==3","gamma==4","delta==5","beta==3","gamma==4",
  "beta==3","gamma==4","delta==5","delta==5","omega==2"];

 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/project/nested', {recursive:true});
 for(const [path,source] of Object.entries(files))await writeFuseFile(fs, path, new TextEncoder().encode(source));
 const environment=createPythonPackageEnvironment();
 try{
  const prepared=await environment.prepare({fs:fs,cwd:'/project',requirementFiles:['requirements.txt'],signal:new AbortController().signal});
  assert.deepEqual(prepared.requested,[...new Set(expected)]);
  await environment.finish(prepared);
 }finally{await environment.dispose();}
});

test('requirements reject active cycles including directory symlinks and permit later reuse',async()=>{
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/project', {recursive:true});
 await symlinkFusePath(fs, '/project', '/project/link');
 await writeFuseFile(fs, '/project/requirements.txt', new TextEncoder().encode('-r link/requirements.txt'));
 const environment=createPythonPackageEnvironment();
 try{
  await assert.rejects(environment.prepare({fs:fs,cwd:'/project',requirementFiles:['requirements.txt'],signal:new AbortController().signal}),/Recursive Python requirements/);
  await writeFuseFile(fs, '/project/requirements.txt', new TextEncoder().encode('alpha==1'));
  const prepared=await environment.prepare({fs:fs,cwd:'/project',requirementFiles:['requirements.txt','requirements.txt'],signal:new AbortController().signal});
  assert.deepEqual(prepared.requested,['alpha==1']);await environment.finish(prepared);
 }finally{await environment.dispose();}
});

test('nested requirements share the caller byte allowance and retain cancellation',async()=>{
 const fs=createMemoryFuseFileSystem();
 await writeFuseFile(fs, '/one', new TextEncoder().encode('-r two'));
 await writeFuseFile(fs, '/two', new TextEncoder().encode('alpha'));
 for(const maxRequirementBytes of [1,6,10,11]){
  const environment=createPythonPackageEnvironment({maxRequirementBytes});
  try{
   const prepare=()=>environment.prepare({fs:fs,cwd:'/',requirementFiles:['one'],signal:new AbortController().signal});
   if(maxRequirementBytes<11)await assert.rejects(prepare);
   else{const prepared=await prepare();assert.deepEqual(prepared.requested,['alpha']);await environment.finish(prepared);}
  }finally{await environment.dispose();}
 }
 const controller=new AbortController(),reason=new Error('stop includes');
 const observed=new Proxy(fs,{get(target,key){if(key==='read')return async(...args:Parameters<typeof target.read>)=>{const bytes=await target.read(...args);controller.abort(reason);return bytes;};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
 const environment=createPythonPackageEnvironment();
 try{await assert.rejects(environment.prepare({fs:observed,cwd:'/',requirementFiles:['one'],signal:controller.signal}),error=>error===reason);}
 finally{await environment.dispose();}
});

test('constraint files remain separate from roots with recorded nested include roles',async()=>{
 const files:Record<string,string>={'/req':'alpha>=1\n-c pins','/pins':'alpha<3\nunused==4\n-r extra\n-c other','/extra':'gamma','/other':'gamma!=2'};
 // Recorded from pip 21.2.4 on CPython 3.11.14.
 const expected=[["alpha>=1",false],
 ["alpha<3",true],
 ["unused==4",true],
 ["gamma",false],
 ["gamma!=2",true]] as const;

 const fs=createMemoryFuseFileSystem();for(const [path,value]of Object.entries(files))await writeFuseFile(fs, path, new TextEncoder().encode(value));
 const environment=createPythonPackageEnvironment();
 try{
  const prepared=await environment.prepare({fs:fs,cwd:'/',requirementFiles:['req'],signal:new AbortController().signal});
  assert.deepEqual(prepared.requested,expected.filter(([,constraint])=>!constraint).map(([requirement])=>requirement));
  assert.deepEqual(prepared.constraints,expected.filter(([,constraint])=>constraint).map(([requirement])=>requirement));
  await environment.finish(prepared);
 }finally{await environment.dispose();}
});

// Recorded index, prerelease, and root results from pip 21.2.4 on CPython 3.11.14.
for(const [lines,expected] of [
 ["--index-url https://first/simple\n--extra-index-url https://extra/simple\nalpha",{"indexes":["https://first/simple","https://extra/simple"],"pre":false,"roots":["alpha"]}],
 ["--extra-index-url https://ignored/simple\n-i \"https://last/simple\"\nalpha",{"indexes":["https://last/simple"],"pre":false,"roots":["alpha"]}],
 ["--no-index\nalpha",{"indexes":[],"pre":false,"roots":["alpha"]}],
 ["--no-index --extra-index-url https://extra/simple\nalpha",{"indexes":["https://extra/simple"],"pre":false,"roots":["alpha"]}],
 ["--no-index\n--index-url https://restored/simple\nalpha",{"indexes":["https://restored/simple"],"pre":false,"roots":["alpha"]}],
 ["-r /child --index-url https://ignored/simple\nalpha",{"indexes":["https://constraint/simple"],"pre":false,"roots":["beta","alpha"]}],
 ["--pre\n--index-url ${INDEX}\nalpha",{"indexes":["https://expanded/simple"],"pre":true,"roots":["alpha"]}],
 ["alpha --index-url https://ignored/simple",{"indexes":["https://constraint/simple"],"pre":false,"roots":["alpha"]}],
 ["alpha --pre",{"indexes":["https://constraint/simple"],"pre":false,"roots":["alpha"]}],
 ["alpha -r /missing",{"indexes":["https://constraint/simple"],"pre":false,"roots":["alpha"]}]
] as const)test('requirements file index directives match recorded pip: '+JSON.stringify(lines),async()=>{
 const files={'/req':lines,'/child':'beta','/pins':'--index-url https://constraint/simple\nalpha<3'};

 const fs=createMemoryFuseFileSystem();for(const [path,value]of Object.entries(files))await writeFuseFile(fs, path, new TextEncoder().encode(value));
 let sourceControls:unknown;
 const environment=createPythonPackageEnvironment({prepareRequirements:async(requirements,context)=>{sourceControls={indexes:context.noIndex?[]:[context.indexUrl,...context.extraIndexUrls??[]],pre:!!context.pre};return requirements;}});
 try{
  const prepared=await environment.prepare({fs:fs,cwd:'/',requirementFiles:['/req'],constraintFiles:['/pins'],env:{INDEX:'https://expanded/simple'},signal:new AbortController().signal});
  assert.deepEqual(prepared.indexUrls,expected.indexes);assert.equal(!!prepared.pre,expected.pre);assert.deepEqual(prepared.requested,expected.roots);
  assert.deepEqual(sourceControls,{indexes:expected.indexes,pre:expected.pre});await environment.finish(prepared);
 }finally{await environment.dispose();}
});
