import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs';
import { PagedStorage } from '@poe-code/safe-fs/storage';
import { RetainedInputCatalog } from './retained-input-catalog.js';
it('stores offsets without serializing native authority',async()=>{
 const fs=createMemoryFuseFileSystem(),signal=new AbortController().signal,pages=new PagedStorage({fs,cwd:'/',env:{},signal},1),catalog=new RetainedInputCatalog(pages,signal);
 try{await catalog.put('/source',{start:8,size:3});expect(await catalog.get('/source')).toEqual({start:8,size:3});expect(await catalog.get('/absent')).toBeUndefined();}finally{await pages.close();}
 expect(await readFuseDirectory(fs, '/')).toEqual([]);
});
it('stores increasing replay records in caller pages and bounds spill writes', async () => {
  const owner = createMemoryFuseFileSystem(); let writes = 0, peak = 0;
  const fs=owner,write=fs.write!.bind(fs);
  fs.write=async(...args)=>{peak=Math.max(peak,args[3].length);writes+=args[3].length;return write(...args);};
  const signal = new AbortController().signal, pages = new PagedStorage({ fs, cwd: '/', env: {}, signal }, 1), catalog = new RetainedInputCatalog(pages, signal);
  try {
    for (let i = 0; i < 500; i++) await catalog.put(`/港😀-${i}`, { start: 8 + i, size: i });
    let count = 0; for await (const [path, row] of catalog.entries()) { expect(path).toBe(`/港😀-${count}`); expect(row.size).toBe(count++); }
    expect(count).toBe(500); expect((await catalog.get('/港😀-499'))?.start).toBe(507); expect(writes).toBeGreaterThan(16384); expect(peak).toBeLessThanOrEqual(16384);
  } finally { await pages.close(); }
  expect(await readFuseDirectory(owner, '/')).toEqual([]);
});
