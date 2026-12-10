import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPptxCommand, type PptxCommandEngine } from "./index.js";
import { test, expect, vi } from "vitest";
import { FsError, type FuseRevision, type FuseStat } from "@poe-code/safe-fs/core";
import { verifyOriginalInput } from "./original-input.js";

const size = 1024 * 1024 + 17;
const original = new Uint8Array(size).fill(42);

for (const mode of ["same", "changed", "short", "long", "error", "cancel", "oversized"] as const) {
  test(`original input comparison bounds native reused chunks and releases handles: ${mode}`, async () => {
    const memory=createMemoryFuseFileSystem(),controller=new AbortController();
    const length=size+(mode==='short'?-1:mode==='long'?1:0);
    await writeFuseFile(memory, '/deck.pptx',new Uint8Array(length).fill(42));
    const fs=memory,buffer=new Uint8Array(65537),release=fs.release.bind(fs);
    let closed=0,reads=0;
    vi.spyOn(fs,'read').mockImplementation(async(_ino,_fh,position,maximum)=>{
      expect(maximum).toBeLessThanOrEqual(65536);reads++;buffer.fill(42);
      if(position&&mode==='error')throw new FsError('EIO');
      if(position&&mode==='cancel')controller.abort(new Error('cancelled'));
      if(position&&mode==='changed')buffer[0]=43;
      return buffer.subarray(0,mode==='oversized'?maximum+1:Math.min(maximum,Math.max(0,length-Number(position))));
    });
    vi.spyOn(fs,'release').mockImplementation(async(...args)=>{closed++;await release(...args);});
    const verification=verifyOriginalInput(fs,'/deck.pptx',original,controller.signal);
    if(mode==='same')await verification;
    else if(mode==='cancel')await expect(verification).rejects.toThrow('cancelled');
    else await expect(verification).rejects.toMatchObject({code:mode==='error'||mode==='oversized'?'EIO':'EAGAIN'});
    expect(closed).toBe(1);expect(reads).toBeLessThanOrEqual(Math.ceil((size+1)/65536)+1);
  });
}

for(const late of [false,true])test(`native unsupported reads never fall back to whole-file access: late=${late}`,async()=>{
  const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, '/deck',original);
  const fs=memory,read=fs.read.bind(fs);let reads=0;
  vi.spyOn(fs,'read').mockImplementation(async(...args)=>{if(++reads > (late ? 1 : 0))throw new FsError('ENOTSUP');return read(...args);});
  await expect(verifyOriginalInput(fs,'/deck',original,new AbortController().signal)).rejects.toMatchObject({code:'ENOTSUP'});
  expect(reads).toBe(late ? 2 : 1);
});

for (const changed of [false, true]) test(`in-place publication verifies the native source revision: changed=${changed}`, async () => {
  const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, '/deck.pptx',original);
  const receipts=new WeakMap<FuseRevision,FuseRevision>();
  const fresh=(stat:FuseStat):FuseStat=>{if(stat.revision===undefined)return stat;const receipt={} as FuseRevision;receipts.set(receipt,stat.revision);return {...stat,revision:receipt};};
  const fs={...memory};let admitted:FuseRevision|undefined;
  fs.lookup=async(...args)=>{const entry=await memory.lookup(...args),attr=fresh(entry.attr);admitted??=attr.type==='file'?attr.revision:undefined;return {...entry,attr};};
  fs.getattr=async(ino,fh,options)=>{const expected=options?.expected;return fresh(await memory.getattr(ino,fh,expected===undefined?options:{...options,expected:receipts.get(expected)??expected}));};
  const published=vi.spyOn(fs,'publish').mockImplementation((parent,name,source,options)=>{expect(options?.expected).toBe(admitted);return memory.publish!(parent,name,source,{...options,expected:options?.expected?receipts.get(options.expected)??options.expected:options?.expected});});
  const engine:PptxCommandEngine={async execute(request){
    const before=await request.readInput('deck.pptx',Infinity);
    if(changed)await writeFuseFile(memory, '/deck.pptx',new Uint8Array(original.length).fill(43));
    await request.publishOutput!({inputPath:'deck.pptx',outputPath:'deck.pptx',bytes:new Uint8Array([1,2,3]),originalBytes:before,inPlace:true,force:false,dryRun:false});
    return {exitCode:0};
  }};
  const args=createCommandArguments([]),execution=Promise.resolve(createPptxCommand({engine}).execute({command:'pptx',args:args.args,argumentValues:args,cwd:'/',env:{},fs,stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(){}},signal:new AbortController().signal}));
  if(changed)await expect(execution).rejects.toMatchObject({code:'stale-input'});else expect((await execution).exitCode).toBe(0);
  expect(published).toHaveBeenCalledTimes(changed?0:1);
});

for (const changed of [false, true]) test(`compares retained originals while both backends reuse scratch memory: ${changed}`, async () => {
  const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, '/deck',original);
  const fs=memory,shared=new Uint8Array(16384),release=fs.release.bind(fs);let reads=0,closed=false;
  vi.spyOn(fs,'read').mockImplementation(async(_ino,_fh,position,maximum)=>{shared.fill(42);return shared.subarray(0,Math.min(shared.length,maximum,Math.max(0,size-Number(position))));});
  vi.spyOn(fs,'release').mockImplementation(async(...args)=>{closed=true;await release(...args);});
  const retained={size,async read(position:number,maximum:number){expect(maximum).toBeLessThanOrEqual(16384);reads++;shared.fill(99);return new Uint8Array(Math.min(maximum,size-position)).fill(changed&&position>0?43:42);}};
  const result=verifyOriginalInput(fs,'/deck',retained,new AbortController().signal);
  if(changed)await expect(result).rejects.toMatchObject({code:'EAGAIN'});else await result;
  expect(reads).toBeGreaterThan(1);expect(closed).toBe(true);
});
