import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem,FsError} from '@poe-code/safe-fs/core';
import {toByteSource} from 'safe-bash-contracts';
import {createPythonExecutorCommands} from './executor.js';

for(const late of [false,true])test('unsupported directory cursors preserve directory diagnostics: late='+late,async()=>{
 const fs=createMemoryFuseFileSystem(),categories:string[]=[];
 fs.readdir=async(_ino,_dh,offset,maxEntries)=>{if(maxEntries===0)return {entries:[],eof:false};if(late&&offset===0n)return {entries:[{name:new TextEncoder().encode('entry'),type:'file',nextOffset:1n}],eof:false};throw new FsError('ENOTSUP');};
 const command=createPythonExecutorCommands({onDiagnostic:event=>{categories.push(event.failure.category);},createExecutor:()=>({terminate(){},async run(start){
  await assert.rejects(async()=>{
   const id=await start.dispatch({op:'directoryOpen',args:['/']});
   await start.dispatch({op:'directoryNext',args:[id]});
   await start.dispatch({op:'directoryNext',args:[id]});
  },{code:'ENOTSUP'});return 0;
 }})})[0]!;
 const result=await command.execute({command:'python',args:['-c','pass'],cwd:'/',env:{},fs:fs,signal:new AbortController().signal,stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(){}}});
 assert.equal(result.exitCode,0);assert.deepEqual(categories,['filesystem-directory']);
});
