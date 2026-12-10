import {expect,test,vi} from 'vitest';
import { iterateFuseDirectory, readFuseDirectory, resolveFusePath } from '../src/fs/fuse-runtime.js';
import {MockS3Client,createS3FuseFileSystem} from '../src/fs/s3/index.js';

async function fixture(){
 const transport=new MockS3Client({buckets:['bucket'],pageSize:1});
 await transport.putObject({Bucket:'bucket',Key:'dir/',Body:new Uint8Array()});
 for(const key of ['dir/a','dir/b','dir/nested/c'])await transport.putObject({Bucket:'bucket',Key:key,Body:Uint8Array.of(1)});
 const fs=createS3FuseFileSystem({transport,bucket:'bucket',pageSize:1});return {transport,fs};
}

test('a complete S3 directory page validates collisions without per-entry requests', async () => {
 const transport = new MockS3Client({ buckets: ['bucket'] });
 for (let index = 0; index < 16; index++) {
  await transport.putObject({ Bucket: 'bucket', Key: `file-${index}`, Body: Uint8Array.of(index) });
 }
 await transport.putObject({ Bucket: 'bucket', Key: 'nested/child', Body: Uint8Array.of(1) });
 const fs = createS3FuseFileSystem({ transport, bucket: 'bucket' });
 try {
  const before = transport.requests.length;
  expect(await readFuseDirectory(fs, '/')).toHaveLength(17);
  expect(transport.requests.slice(before).map(request => request.operation)).toEqual(['listObjectsV2']);
  await transport.putObject({ Bucket: 'bucket', Key: 'file-0/child', Body: Uint8Array.of(1) });
  await expect(readFuseDirectory(fs, '/')).rejects.toMatchObject({ code: 'ENOTSUP' });
 } finally {
  await fs.destroy();
 }
});

test('S3 directory iteration is lazy, paged, and stops fetching after return',async()=>{
 const {transport,fs}=await fixture();


 const before=transport.requests.length,iterator=iterateFuseDirectory(fs,'/dir')[Symbol.asyncIterator]();
 expect(transport.requests).toHaveLength(before);
 const first=await iterator.next();expect(first.done).toBe(false);expect(new TextDecoder().decode(first.value!.name)).toBe('a');
 expect(transport.requests.filter(request=>request.operation==='listObjectsV2'&&'Delimiter' in request.input&&request.input.Delimiter&&request.input.ContinuationToken).length).toBeLessThanOrEqual(1);
 const after=transport.requests.length;await iterator.return(undefined);expect(transport.requests).toHaveLength(after);
 const entries=[];for await(const entry of iterateFuseDirectory(fs,'/dir'))entries.push({name:new TextDecoder().decode(entry.name),type:entry.type});
 expect(entries).toEqual([{name:'a',type:'file'},{name:'b',type:'file'},{name:'nested',type:'directory'}]);
});

test('native S3 cookies rewind and revisit without eagerly reading later pages',async()=>{
 const {transport,fs}=await fixture();const entry=await resolveFusePath(fs,'/dir');
 const listing=vi.spyOn(transport,'listObjectsV2');
 const dh=await fs.opendir(entry.ino);
 try{
  expect(listing).not.toHaveBeenCalled();
  expect(await fs.readdir(entry.ino,dh,0n,0)).toEqual({entries:[],eof:false});
  expect(listing).not.toHaveBeenCalled();
  const first=await fs.readdir(entry.ino,dh,0n,1);
  const second=await fs.readdir(entry.ino,dh,first.entries[0]!.nextOffset,1);
  expect(new TextDecoder().decode(second.entries[0]!.name)).toBe('b');
  expect(await fs.readdir(entry.ino,dh,0n,1)).toEqual(first);
  expect(await fs.readdir(entry.ino,dh,first.entries[0]!.nextOffset,100)).toEqual(second);
 }finally{await fs.releasedir(entry.ino,dh);await entry.forget();await fs.destroy();}
});

test('native S3 directory release drains admitted reads and revokes later requests',async()=>{
 const {transport,fs}=await fixture();const entry=await resolveFusePath(fs,'/dir'),dh=await fs.opendir(entry.ino);
 let unblock!:()=>void,started!:()=>void;
 const ready=new Promise<void>(resolve=>{started=resolve;}),gate=new Promise<void>(resolve=>{unblock=resolve;});
 const list=transport.listObjectsV2.bind(transport);
 vi.spyOn(transport,'listObjectsV2').mockImplementation(async(input,options)=>{started();await gate;return list(input,options);});
 const reading=fs.readdir(entry.ino,dh,0n,1);await ready;
 let closed=false;const closing=fs.releasedir(entry.ino,dh).then(()=>{closed=true;});
 await Promise.resolve();expect(closed).toBe(false);
 await expect(fs.readdir(entry.ino,dh,0n,1)).rejects.toMatchObject({code:'EBADF'});
 unblock();expect(new TextDecoder().decode((await reading).entries[0]!.name)).toBe('a');await closing;
 await entry.forget();await fs.destroy();
});

test('S3 directory iteration rejects cancellation between pulls and file/prefix collisions',async()=>{
 const {transport,fs}=await fixture();
 const controller=new AbortController(),iterator=iterateFuseDirectory(fs,'/dir',{signal:controller.signal})[Symbol.asyncIterator]();
 await iterator.next();const before=transport.requests.length;controller.abort(false);await expect(iterator.next()).rejects.toBe(false);expect(transport.requests).toHaveLength(before);
 await transport.putObject({Bucket:'bucket',Key:'dir/a/child',Body:Uint8Array.of(1)});
 await expect(iterateFuseDirectory(fs,'/dir')[Symbol.asyncIterator]().next()).rejects.toMatchObject({code:'ENOTSUP'});
});

test('S3 iterator snapshots a page and its continuation before caller pauses',async()=>{
 const {transport}=await fixture();const original=transport.listObjectsV2.bind(transport);
 let page:Awaited<ReturnType<typeof original>>|undefined;
 transport.listObjectsV2=async(input,options)=>{const result={...await original(input,options)};if(input.Delimiter)page=result;return result;};
 const fs=createS3FuseFileSystem({transport,bucket:'bucket',pageSize:1});const iterator=iterateFuseDirectory(fs,'/dir')[Symbol.asyncIterator]();
 expect(new TextDecoder().decode((await iterator.next()).value!.name)).toBe('a');
 Object.assign(page!,{IsTruncated:false,NextContinuationToken:'poison'});
 expect(new TextDecoder().decode((await iterator.next()).value!.name)).toBe('b');
 await iterator.return(undefined);
});

test('S3 pagination rejects repeated token cycles and caps empty pages',async()=>{
 for(const limit of [undefined,2]){
  const {transport}=await fixture();const original=transport.listObjectsV2.bind(transport);let calls=0;
  transport.listObjectsV2=async(input,options)=>input.Delimiter?{IsTruncated:true,NextContinuationToken:['a','b','c','b','c'][Math.min(calls++,4)]}:original(input,options);
  const fs=createS3FuseFileSystem({transport,bucket:'bucket',...(limit?{maxListEntries:limit}:{})});
  await expect(iterateFuseDirectory(fs,'/dir')[Symbol.asyncIterator]().next()).rejects.toMatchObject({code:limit?'EFBIG':'EIO'});
  expect(calls).toBeLessThanOrEqual(6);
 }
});

test('S3 iterator rejects oversized pages and honors request admission',async()=>{
 const {transport}=await fixture();const original=transport.listObjectsV2.bind(transport);
 transport.listObjectsV2=async(input,options)=>input.Delimiter?{Contents:[{Key:'dir/a',Size:1},{Key:'dir/b',Size:1}]}:original(input,options);
 const fs=createS3FuseFileSystem({transport,bucket:'bucket',pageSize:1});
 await expect(iterateFuseDirectory(fs,'/dir')[Symbol.asyncIterator]().next()).rejects.toMatchObject({code:'EIO'});
 const before=transport.requests.length,limited=createS3FuseFileSystem({transport,bucket:'bucket',maxRequests:1});
 await expect(iterateFuseDirectory(limited,'/dir')[Symbol.asyncIterator]().next()).rejects.toMatchObject({code:'EFBIG'});
 expect(transport.requests.length-before).toBe(1);
});

test('buffered S3 listing still rejects any repeated token, even when later tokens would advance',async()=>{
 const {transport}=await fixture();const original=transport.listObjectsV2.bind(transport);let calls=0;
 const tokens=['a','b','c','b','d'];
 transport.listObjectsV2=async(input,options)=>input.Delimiter?calls<tokens.length?{IsTruncated:true,NextContinuationToken:tokens[calls++]}:{IsTruncated:false}:original(input,options);
 const fs=createS3FuseFileSystem({transport,bucket:'bucket'});
 await expect(readFuseDirectory(fs,'/dir')).rejects.toMatchObject({code:'EIO'});
 expect(calls).toBe(4);
});
