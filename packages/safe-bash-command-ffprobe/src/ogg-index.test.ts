import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { PagedStorage, IntegerTable } from "@poe-code/safe-fs/storage";
import { parseAudio, probeOggStreamSource } from "@poe-code/audio-ast";
import { afterAll, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { OggIndex } from "./ogg-index.js";

// Keep spill and cleanup coverage independent of the production cache budget.
vi.hoisted(() => vi.resetModules());
afterAll(() => {
  vi.doUnmock("@poe-code/safe-fs/storage");
  vi.resetModules();
});

vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...actual, PagedStorage: class extends actual.PagedStorage {
    constructor(context: ConstructorParameters<typeof actual.PagedStorage>[0], pages = 4) {
      super(context, pages);
    }
  } };
});

function page(data: Uint8Array, lacing: number[], serial: number, sequence: number, flags: number, granule = 0n) {
  const bytes = new Uint8Array(27 + lacing.length + data.length), view = new DataView(bytes.buffer);
  bytes.set([79,103,103,83,0,flags]); view.setBigUint64(6, granule, true); view.setUint32(14, serial, true); view.setUint32(18, sequence, true);
  bytes[26] = lacing.length; bytes.set(lacing,27); bytes.set(data,27+lacing.length);
  let crc = 0;
  for (const byte of bytes) { crc ^= byte << 24; for (let bit = 0; bit < 8; bit++) crc = crc << 1 ^ (crc & 0x80000000 ? 0x04c11db7 : 0); }
  view.setUint32(22,crc>>>0,true); return bytes;
}
function join(parts: Uint8Array[]) { const bytes = new Uint8Array(parts.reduce((n,p)=>n+p.length,0)); let offset=0; for(const part of parts){bytes.set(part,offset);offset+=part.length;} return bytes; }
function packets(serial: number, values: Uint8Array[]) {
  const pages: Uint8Array[] = []; let sequence = 0;
  for (const [index, value] of values.entries()) {
    for (let at = 0; at <= value.length;) {
      const length = Math.min(65025, value.length-at), final = length < 65025;
      const laces = Array.from({length: Math.floor(length/255)},()=>255);
      if (final) laces.push(length%255);
      pages.push(page(value.subarray(at,at+length),laces,serial,sequence++,
        (index===0&&at===0?2:0)|(at?1:0)|(index===values.length-1&&final?4:0), final ? BigInt(index*48000) : 0xffffffffffffffffn));
      at+=length; if(final)break;
    }
  }
  return pages;
}
function setup(bytes: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), borrowed = new Uint8Array(16384); let reads = 0;
  const index = new OggIndex({size: bytes.length,async read(offset,length){expect(length).toBeLessThanOrEqual(16384);reads++;borrowed.set(bytes.subarray(offset,offset+length));return borrowed.subarray(0,length);}}, {fs, cwd:"/",env:{},signal:controller.signal});
  return {index,fs,controller,reads:()=>reads};
}
async function materialize(source: {size:number;read(offset:number,length:number):Promise<Uint8Array>}) {
  const chunks=[]; for(let at=0;at<source.size;){const bytes=await source.read(at,Math.min(16384,source.size-at));expect(bytes.length).toBeGreaterThan(0);chunks.push(bytes);at+=bytes.length;} return join(chunks);
}

it("indexes large continued header/comment packets and skips sample packet spans", async()=>{
  const head=new Uint8Array(140000).fill(7),comments=new Uint8Array(190000).map((_,i)=>i%251),audio=new Uint8Array(300000).fill(11);
  const bytes=join(packets(42,[head,comments,audio])),{index,fs}=setup(bytes);
  try {
    await index.scan(new MediaBudgetTracker());const streams=[];for await(const stream of index.streams())streams.push(stream);
    expect(streams).toHaveLength(1);const stream=streams[0]!;
    expect(stream.serial).toBe(42);expect(stream.size).toBe(bytes.length);expect(stream.granule).toBe(96000n);expect(stream.packets).toBe(3);
    expect(await materialize(stream.head!)).toEqual(head);expect(await materialize(stream.comments!)).toEqual(comments);
    expect(await stream.comments!.read(65020,20)).toEqual(comments.slice(65020,65040));
    expect(await stream.comments!.read(12,5)).toEqual(comments.slice(12,17));
  }finally{await index.close();}
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
it("preserves first completed packet order, interleaved streams, empty packets and final known granules",async()=>{
  const a=packets(99,[new Uint8Array(80000).fill(3),new Uint8Array()]);
  const b=packets(2,[Uint8Array.of(4),Uint8Array.of(5)]);
  const bytes=join([a[0]!,b[0]!,a[1]!,b[1]!,a[2]!]),{index}=setup(bytes);
  try{await index.scan(new MediaBudgetTracker());const streams=[];for await(const stream of index.streams())streams.push(stream);
    expect(streams.map(s=>s.serial)).toEqual([2,99]);expect(streams.map(s=>s.granule)).toEqual([48000n,48000n]);
    expect((await materialize(streams[1]!.head!)).length).toBe(80000);expect(streams[1]!.comments!.size).toBe(0);
    expect(await materialize(streams[0]!.comments!)).toEqual(Uint8Array.of(5));
  }finally{await index.close();}
});
it("spills stream state beyond its bounded index cache",async()=>{
  const bytes=join(Array.from({length:300},(_,i)=>packets(300-i,[Uint8Array.of(i%251)] )).flat()),{index,fs}=setup(bytes);
  try {await index.scan(new MediaBudgetTracker());let count=0;for await(const stream of index.streams()){
    expect(stream.serial).toBe(300-count);expect(await materialize(stream.head!)).toEqual(Uint8Array.of(count%251));expect(stream.comments).toBeUndefined();count++;
  }expect(count).toBe(300);}finally{await index.close();}expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
for(const [name,bytes,message] of [
  ["empty",new Uint8Array(),"Incomplete Ogg stream"],
  ["missing BOS",page(Uint8Array.of(1),[1],1,0,4),"Missing Ogg beginning-of-stream"],
  ["missing EOS",page(Uint8Array.of(1),[1],1,0,2),"Incomplete Ogg stream"],
  ["sequence",join([page(Uint8Array.of(1),[1],1,0,2),page(Uint8Array.of(2),[1],1,2,4)]),"Invalid Ogg sequence/continuation"],
  ["continuation",join([page(new Uint8Array(255),[255],1,0,2),page(Uint8Array.of(2),[1],1,1,4)]),"Invalid Ogg sequence/continuation"],
  ["ended",join([page(Uint8Array.of(1),[1],1,0,6),page(Uint8Array.of(2),[1],1,1,4)]),"Invalid Ogg sequence/continuation"],
  ["incomplete packet",page(new Uint8Array(255),[255],1,0,6),"Incomplete final Ogg packet"]
] as const)it(`rejects ${name} logical structure`,async()=>{
  const {index,fs}=setup(bytes);try{await expect(index.scan(new MediaBudgetTracker())).rejects.toThrow(message);}finally{await index.close();}expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
it("does not retain borrowed source buffers and checks replay cancellation",async()=>{
  const bytes=join(packets(1,[new Uint8Array(100000).fill(12)])),{index,controller}=setup(bytes);
  try{await index.scan(new MediaBudgetTracker());const iterator=index.streams(),stream=(await iterator.next()).value!;await iterator.return();
    controller.abort(new Error("cancelled replay"));await expect(stream.head!.read(0,10)).rejects.toThrow("cancelled replay");
  }finally{await index.close();}
});

it("retires cached packet views when the index closes",async()=>{
  const {index,reads}=setup(join(packets(1,[Uint8Array.of(1,2,3)])));
  await index.scan(new MediaBudgetTracker());const iterator=index.streams(),stream=(await iterator.next()).value!;await iterator.return();
  await stream.head!.read(0,1);await index.close();const count=reads();
  await expect(stream.head!.read(1,1)).rejects.toThrow("Ogg index is closed");expect(reads()).toBe(count);
});

it("handles zero laces terminating an exact-page packet and ignores unknown final granules",async()=>{
  const bytes=join([page(new Uint8Array(65025).fill(6),new Array(255).fill(255),1,0,2,0xffffffffffffffffn),page(new Uint8Array(),[0],1,1,1,123n),page(Uint8Array.of(7),[1],1,2,4,0xffffffffffffffffn)]);
  const {index}=setup(bytes);try{await index.scan(new MediaBudgetTracker());for await(const stream of index.streams()){
    expect(stream.packets).toBe(2);expect(stream.granule).toBe(123n);expect(await materialize(stream.head!)).toEqual(new Uint8Array(65025).fill(6));expect(await materialize(stream.comments!)).toEqual(Uint8Array.of(7));
  }}finally{await index.close();}
});

it("composes retained packet spans with bounded Opus metadata parsing",async()=>{
  const head=new Uint8Array(19);head.set(new TextEncoder().encode('OpusHead'));head[8]=1;head[9]=2;new DataView(head.buffer).setUint16(10,312,true);
  const value=new TextEncoder().encode('TITLE='+ 'é😀'.repeat(15000)),comments=new Uint8Array(20+value.length),view=new DataView(comments.buffer);
  comments.set(new TextEncoder().encode('OpusTags'));view.setUint32(12,1,true);view.setUint32(16,value.length,true);comments.set(value,20);
  const bytes=join(packets(1,[head,comments,Uint8Array.of(1)])),{index}=setup(bytes);
  try {await index.scan(new MediaBudgetTracker());for await(const stream of index.streams()){
    const parsed=await probeOggStreamSource({head:stream.head!,comments:stream.comments,granule:stream.granule,size:stream.size});
    expect(parsed).toEqual(parseAudio(bytes).streams[0]);
    const spans:unknown[]=[];const bounded=await probeOggStreamSource({head:stream.head!,comments:stream.comments,granule:stream.granule,size:stream.size},{onComment:async span=>{spans.push(span);}});
    expect(bounded).toEqual({...parsed,tags:{}});expect(spans).toEqual([{offset:20,length:value.length}]);
  }}finally{await index.close();}
});

for (const layout of ["simultaneous", "chained"] as const) it(`rejects ${layout} serials before allocating or indexing beyond maxStreams`, async () => {
  const first = page(Uint8Array.of(1), [1], 7, 0, layout === "chained" ? 6 : 2);
  const second = page(Uint8Array.of(2), [1], 8, 0, 6);
  const { index, fs } = setup(join([first, second]));
  const allocate = vi.spyOn(PagedStorage.prototype, "allocate");
  const set = vi.spyOn(IntegerTable.prototype, "set");
  try {
    await expect(index.scan(new MediaBudgetTracker({ maxStreams: 1 }))).rejects.toThrow("maxStreams");
    expect(allocate.mock.calls.filter(([size]) => size === 128)).toHaveLength(1);
    expect(set.mock.calls.map(([serial]) => serial)).toEqual([7n]);
    await expect(index.streams().next()).rejects.toThrow("not validated");
  } finally {
    allocate.mockRestore(); set.mockRestore(); await index.close();
  }
  expect((Reflect.get(Reflect.get(index, "storage"), "pages") as Map<number, unknown>).size).toBe(0);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
it("cancels scanning before admitting the next serial and releases retained state", async () => {
  const first = page(Uint8Array.of(1), [1], 7, 0, 6);
  const bytes = join([first, page(Uint8Array.of(2), [1], 8, 0, 6)]);
  const { index, fs, controller } = setup(bytes);
  const source = Reflect.get(index, "source") as { read(offset: number, length: number): Promise<Uint8Array> };
  const read = source.read.bind(source);
  vi.spyOn(source, "read").mockImplementation(async (offset, length) => {
    if (offset >= first.length) controller.abort(new Error("cancelled scan"));
    return read(offset, length);
  });
  const set = vi.spyOn(IntegerTable.prototype, "set");
  try {
    await expect(index.scan(new MediaBudgetTracker({ maxStreams: 2 }))).rejects.toThrow("cancelled scan");
    expect(set.mock.calls.map(([serial]) => serial)).toEqual([7n]);
  } finally { set.mockRestore(); await index.close(); }
  expect((Reflect.get(Reflect.get(index, "storage"), "pages") as Map<number, unknown>).size).toBe(0);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
