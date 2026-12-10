import {expect,it,vi} from 'vitest';
import { createMemoryFuseFileSystem, readFuseFile, mkdirFusePath, readFuseDirectory, renameFusePath, writeFuseFile, statFusePath, type FuseRevision, type FuseStat } from '@poe-code/safe-fs/core';
import {createDocumentArchive} from './create.js';
import {publishDocumentArchive} from './publication.js';
import {textContext} from '../tests/fixtures/text.js';
import {extractDocumentArchive} from './extract.js';
import {textFixture} from '../tests/fixtures/text.js';

it('publishes documents directly through retained native filesystem authority',async()=>{
  const fs=createMemoryFuseFileSystem();
  const archive=await createDocumentArchive({},textContext);
  const result=await publishDocumentArchive(archive,{output:'/result.docx'},{...textContext,filesystem:fs,encoding:{order:'input',compression:'store'}});
  expect(result.published).toHaveLength(1);
  expect((await readFuseFile(fs,'/result.docx')).length).toBeGreaterThan(0);
});

it('refuses publication after a retained destination ancestor is replaced',async()=>{
  const memory=createMemoryFuseFileSystem();await mkdirFusePath(memory, '/output');
  const fs=memory,publish=fs.publish!.bind(fs);
  vi.spyOn(fs,'publish').mockImplementation(async(...args)=>{
    await renameFusePath(memory, '/output','/detached');await mkdirFusePath(memory, '/output');
    return publish(...args);
  });
  const archive=await createDocumentArchive({},textContext);
  await expect(publishDocumentArchive(archive,{output:'/output/result.docx'},{...textContext,filesystem:fs,encoding:{order:'input',compression:'store'}})).rejects.toMatchObject({code:'conflict',published:[]});
  expect(await readFuseDirectory(memory, '/output')).toEqual([]);
  expect(await readFuseDirectory(memory, '/detached')).toEqual([]);
});

it('retains completed extraction receipts and releases every reference after cleanup fails',async()=>{
  const memory=createMemoryFuseFileSystem(),fs=memory,publish=fs.publish!.bind(fs),forget=fs.forget.bind(fs);
  let committed:Awaited<ReturnType<typeof publish>>|undefined,cleanups=0;
  vi.spyOn(fs,'publish').mockImplementation(async(...args)=>{committed=await publish(...args);return committed;});
  vi.spyOn(fs,'forget').mockImplementation(async(...args)=>{await forget(...args);cleanups++;if(args[0]===committed?.ino)throw new Error('cleanup unavailable');});
  await expect(extractDocumentArchive(await textFixture('<w:p/>'),{outputDir:'/extracted',allowPartialOutput:true},{...textContext,filesystem:fs})).rejects.toMatchObject({data:{complete:false,possiblePartialOutput:true,entries:expect.arrayContaining([expect.objectContaining({published:true})])}});
  expect(cleanups).toBeGreaterThan(1);
  expect((await readFuseDirectory(memory, '/extracted')).length).toBeGreaterThan(0);
});


for(const inPlace of [false,true])for(const change of ['none','admission','publication'] as const){
  if(!inPlace&&change==='publication')continue;
  it(`validates original document admission with fresh receipts: inPlace=${inPlace} change=${change}`,async()=>{
    const memory=createMemoryFuseFileSystem(),fs={...memory},receipts=new WeakMap<FuseRevision,FuseRevision>();
    const fresh=(stat:FuseStat):FuseStat=>{if(stat.type!=='file'||stat.revision===undefined)return stat;const revision={} as FuseRevision;receipts.set(revision,stat.revision);return {...stat,revision};};
    fs.lookup=async(...args)=>{const entry=await memory.lookup(...args);return {...entry,attr:fresh(entry.attr)};};
    fs.getattr=async(ino,fh,options)=>{const expected=options?.expected;return fresh(await memory.getattr(ino,fh,expected===undefined?options:{...options,expected:receipts.get(expected)??expected}));};
    await writeFuseFile(memory,'/input.docx',Uint8Array.of(1,2,3));
    await writeFuseFile(memory,'/output.docx',Uint8Array.of(4,5,6));
    const input={path:'/input.docx',stat:await statFusePath(fs,'/input.docx')},path=inPlace?input.path:'/output.docx';
    const changed=Uint8Array.of(7,8,9);
    if(change==='admission')await writeFuseFile(memory,input.path,changed);
    const publish=vi.spyOn(fs,'publish').mockImplementation(async(parent,name,source,options)=>{
      if(inPlace)expect(options?.expected).toBe(input.stat.revision);
      if(change==='publication')await writeFuseFile(memory,input.path,changed);
      return memory.publish!(parent,name,source,{...options,expected:options?.expected?receipts.get(options.expected)??options.expected:options?.expected});
    });
    try{
      const archive=await createDocumentArchive({},textContext);
      const result=publishDocumentArchive(archive,{input,...(inPlace?{inPlace:true}:{output:path,force:true})},{...textContext,filesystem:fs,encoding:{order:'input',compression:'store'}});
      if(change==='none'){
        expect((await result).published).toHaveLength(1);
        expect((await readFuseFile(memory,path)).length).toBeGreaterThan(3);
      }else{
        await expect(result).rejects.toMatchObject({code:'conflict',published:[]});
        expect(await readFuseFile(memory,input.path)).toEqual(changed);
      }
      expect(publish).toHaveBeenCalledTimes(change==='admission'?0:1);
    }finally{await memory.destroy();}
  });
}
