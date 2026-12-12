import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {createPythonPackageEnvironment} from './provisioning.js';

test('requirement file continuations and comments match recorded pip preprocessing',async()=>{
 const sources=[
  'alpha\\\n==1\nbeta',
  'alpha \\\n >=1,\\\n <3 # constraint',
  '# ignored\\\nalpha==1',
  'alpha\\\n # comment\\\nbeta',
  'alpha # ignored\\\nbeta\ngamma',
  'alpha\\',
  'alpha\\\r\n==1\rbeta',
  'alpha\\\n\\==1\\\n\nbeta',
  'alpha @ https://example.test/a.whl#sha256=abc\\\n123 # comment',
  'alpha\\ \nbeta',
  'alpha\vbeta\fgamma\u0085delta\u2028epsilon\u2029zeta',
 ];
 // Recorded from pip 21.2.4 on CPython 3.11.14.
 const expected=[["alpha==1","beta"],
 ["alpha  >=1, <3"],
 ["alpha==1"],
 ["alpha","beta"],
 ["alpha","gamma"],
 ["alpha"],
 ["alpha==1","beta"],
 ["alpha==1","beta"],
 ["alpha @ https://example.test/a.whl#sha256=abc123"],
 ["alpha\\","beta"],
 ["alpha","beta","gamma","delta","epsilon","zeta"]] as const;

 for(const [index,source] of sources.entries()){
  const fs=createMemoryFuseFileSystem();await writeFuseFile(fs, '/requirements.txt', new TextEncoder().encode(source));
  const environment=createPythonPackageEnvironment();
  try {
   const prepared=await environment.prepare({fs:fs,cwd:'/',requirementFiles:['requirements.txt'],signal:new AbortController().signal});
   assert.deepEqual(prepared.requested,expected[index],JSON.stringify(source));
   await environment.finish(prepared);
  }finally{await environment.dispose();}
 }
});

test('requirements expand only caller environment values using recorded pip substitution order',async()=>{
 const env=Object.setPrototypeOf({VERSION:'1.2',NEXT:'${VERSION}',EMPTY:'',lower:'wrong',DOLLARS:'$&$$',_1:'allowed'},{INHERITED:'not-visible'});
 const sources=['alpha==${VERSION}','alpha==${MISSING}','alpha==${EMPTY}','alpha==${lower}','alpha==${_1}',
  'alpha==${NEXT}','alpha==${NEXT}-${VERSION}','alpha==${VERSION}-${NEXT}',
  'alpha==${DOLLARS}','alpha==${INHERITED}','alpha==${}','alpha==$VERSION','alpha==${BAD-NAME}','alpha==${VERSION','alpha==${VER\\\nSION} # ${NEXT}', 'alpha==${bad${VERSION}}'];
 // Recorded from pip 21.2.4 on CPython 3.11.14.
 const expected=[["alpha==1.2"],
 ["alpha==${MISSING}"],
 ["alpha==${EMPTY}"],
 ["alpha==${lower}"],
 ["alpha==allowed"],
 ["alpha==${VERSION}"],
 ["alpha==1.2-1.2"],
 ["alpha==1.2-${VERSION}"],
 ["alpha==$&$$"],
 ["alpha==${INHERITED}"],
 ["alpha==${}"],
 ["alpha==$VERSION"],
 ["alpha==${BAD-NAME}"],
 ["alpha==${VERSION"],
 ["alpha==1.2"],
 ["alpha==${bad1.2}"]] as const;

 for(const [index,source] of sources.entries()){
  const fs=createMemoryFuseFileSystem();await writeFuseFile(fs, '/requirements.txt', new TextEncoder().encode(source));
  const environment=createPythonPackageEnvironment();
  try{
   const prepared=await environment.prepare({fs:fs,cwd:'/',env,requirementFiles:['requirements.txt'],signal:new AbortController().signal});
   assert.deepEqual(prepared.requested,expected[index],source);await environment.finish(prepared);
   const isolated=await environment.prepare({fs:fs,cwd:'/',requirementFiles:['requirements.txt'],signal:new AbortController().signal});
   if(source==='alpha==${VERSION}')assert.deepEqual(isolated.requested,[source]);
   await environment.finish(isolated);
  }finally{await environment.dispose();}
 }
});
