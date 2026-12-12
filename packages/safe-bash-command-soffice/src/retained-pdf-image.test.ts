import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { encodePng } from "@poe-code/pdf-ast";
import { retainPdfImage } from "./retained-pdf-image.js";

for (const mode of ['read', 'write', 'allocate', 'cancel'] as const) it(`preserves image backing ${mode} failures`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), storage = new PagedStorage({fs,cwd:'/',env:{},signal:controller.signal});
  const png = encodePng({width:1,height:1,data:Uint8Array.of(255,0,0,255)}), position = storage.allocate(png.length);
  await storage.write(position,png);
  const failure = new Error('backing failure'); let reads = 0;
  const backing = new Proxy(storage,{get(target,key){
    if (key === 'read') return async (offset: number, length: number) => {
      if (++reads === 3) { if (mode === 'cancel') controller.abort(failure); else if (mode === 'read') throw failure; }
      return target.read(offset,length);
    };
    if (key === 'allocate' && mode === 'allocate') return () => {throw failure;};
    if (key === 'write' && mode === 'write') return async () => {throw failure;};
    const value = Reflect.get(target,key,target); return typeof value === 'function' ? value.bind(target) : value;
  }});
  try { await assert.rejects(retainPdfImage(backing,{position,size:png.length,width:24,height:24},controller.signal),error=>error===failure); }
  finally {await storage.close();}
});

for (const lossless of [true, false]) for (const mode of ['write', 'cancel'] as const) {
  it(`propagates ${mode} during ${lossless ? 'lossless' : 'JPEG'} encoding`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const storage = new PagedStorage({fs, cwd: '/', env: {}, signal: controller.signal});
    const png = encodePng({width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(255)});
    const position = await storage.append(png), failure = new Error('encoding interrupted');
    const backing = new Proxy(storage, {get(target, key) {
      if (key === 'append') return async (bytes: Uint8Array) => {
        if (mode === 'cancel') {controller.abort(failure); return target.append(bytes);}
        throw failure;
      };
      if (key === 'read') return (offset: number, length: number) => {
        assert.ok(length <= 16384, 'image decoding and encoding use bounded reads');
        return target.read(offset, length);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }});
    try {
      await assert.rejects(retainPdfImage(backing, {position, size: png.length, width: 144, height: 72}, controller.signal, lossless), error => error === failure);
      if (mode === "write") assert.deepEqual(await storage.read(position, png.length), png);
    } finally {await storage.close();}
  });
}
