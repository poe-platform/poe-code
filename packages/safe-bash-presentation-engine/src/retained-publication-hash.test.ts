import {expect, it, vi} from 'vitest';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs/core';
import {RustHash} from 'safe-bash-checksum-engine';
import {stageRetainedSlideSettings} from './retained-slide-publication.js';
import {stageRetainedXmlReplacement} from './retained-xml-publication.js';

for(const operation of ['slides','xml'] as const) {
 for(const mode of ['pre-aborted','read-error','abort-at-eof'] as const) {
  it(`retires ${operation} fingerprint resources on ${mode}`,async()=>{
   const controller=new AbortController(),failure=new Error(mode),fs=createMemoryFuseFileSystem();
   let pulls=0,closed=false;
   const input={size:3,read:vi.fn(async()=>{throw new Error('archive reads forbidden');}),
    async *stream(){
     try {
      pulls++;yield Uint8Array.of(1,2,3);
      if(mode==='read-error')throw failure;
      controller.abort(failure);
     }finally{closed=true;}
    }};
   if(mode==='pre-aborted')controller.abort(failure);
   const settings={signal:controller.signal,workingStorage:{fs,directory:'/',cacheBytes:16384}};
   const output={json:true,dryRun:false,maxOutputBytes:1024};
   const destroyed:RustHash[]=[],destroy=RustHash.prototype.destroy;
   const spy=vi.spyOn(RustHash.prototype,'destroy').mockImplementation(function(this:RustHash){
    destroy.call(this);destroyed.push(this);
   });
   try {
    const run=operation==='slides'
     ?stageRetainedSlideSettings(input,{selection:{kind:'slide',all:true},hidden:true},settings,output)
     :stageRetainedXmlReplacement(input,{async *[Symbol.asyncIterator](){yield new TextEncoder().encode('<root/>');}},{part:'/slide.xml'},settings,output);
    await expect(run).rejects.toBe(failure);
    expect(pulls).toBe(mode==='pre-aborted'?0:1);
    expect(closed).toBe(mode!=='pre-aborted');
    expect(input.read).not.toHaveBeenCalled();
    expect(destroyed).toHaveLength(1);
    expect(()=>destroyed[0]!.update(new Uint8Array())).toThrow('finalized or destroyed');
    expect(await readFuseDirectory(fs, '/')).toEqual([]);
   }finally{spy.mockRestore();}
  });
 }
}
