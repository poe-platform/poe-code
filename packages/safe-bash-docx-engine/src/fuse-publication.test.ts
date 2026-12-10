import {expect,it,vi} from 'vitest';
import { createMemoryFuseFileSystem, readFuseFile, mkdirFusePath, readFuseDirectory, renameFusePath } from '@poe-code/safe-fs/core';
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
