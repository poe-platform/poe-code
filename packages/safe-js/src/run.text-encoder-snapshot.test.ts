import {expect, it, vi} from "vitest";
import {createRealm, dump, run} from "./index.js";

it.each(["encode", "encodeInto", "encoding", "subclass", "null-prototype"])("retains TextEncoder %s across repeated checkpoints", async kind => {
  const setup = kind === "subclass" ? "class Encoder extends TextEncoder {#n=42;read(){return this.#n}}const encoder=new Encoder();" : "const encoder=new TextEncoder();";
  const action = kind === "encodeInto" ? 'const bytes=new Uint8Array(6);return [encoder.encodeInto("é😀",bytes),Array.from(bytes)];' :
    kind === "encoding" ? "return encoder.encoding;" : kind === "subclass" ? 'return [Array.from(encoder.encode("hi")),encoder.read(),encoder instanceof Encoder];' :
    kind === "null-prototype" ? 'return Array.from(TextEncoder.prototype.encode.call(encoder,"hi"));' : 'return Array.from(encoder.encode("hi"));';
  const expected = kind === "encodeInto" ? [{read:3,written:6},[195,169,240,159,152,128]] : kind === "encoding" ? "utf-8" : kind === "subclass" ? [[104,105],42,true] : [104,105];
  const source = setup + (kind === "null-prototype" ? "Object.setPrototypeOf(encoder,null);" : "") + "mark();" + action;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings:{mark:()=>entered.resolve()}});
  try {
    await entered.promise;await original.pause();
    let snapshot = JSON.parse(await dump(original));
    const mark = vi.fn();
    for (let cycle=0;cycle<2;cycle++) {
      const restored = run(source,{snapshot,bindings:{mark}});
      await restored.pause();
      try {snapshot=JSON.parse(await dump(restored));} finally {restored.resume();}
      expect(await restored).toMatchObject({ok:true,returnValue:expected});
    }
    expect(mark).not.toHaveBeenCalled();
  } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it("retains TextEncoder in a persistent realm",async()=>{
  let realm=createRealm({classicScripts:true});
  try {
    expect(await realm.evaluate('const encoder=new TextEncoder();void 0;')).toMatchObject({ok:true});
    for(let cycle=0;cycle<2;cycle++){
      const snapshot=JSON.parse(await dump(realm));await realm.close();realm=createRealm({snapshot});
      expect(await realm.evaluate('[encoder.encoding,Array.from(encoder.encode("hi"))];')).toMatchObject({ok:true,returnValue:['utf-8',[104,105]]});
    }
  } finally {await realm.close();}
});

it("preserves encoder identity, descriptors and extensibility without branding lookalikes",async()=>{
  const source=`const encoder=new TextEncoder();const alias=encoder;const symbol=Symbol();
    Object.defineProperty(encoder,symbol,{value:42});Object.freeze(encoder);
    const fake=Object.create(TextEncoder.prototype);const proxy=new Proxy(encoder,{});mark();
    const errors=[];for(const value of [fake,proxy]){try{TextEncoder.prototype.encode.call(value,"x")}catch(e){errors.push(e instanceof TypeError)}}
    return [encoder===alias,encoder[symbol],Object.isFrozen(encoder),Array.from(encoder.encode("hi")),errors];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  const expected=[true,42,true,[104,105],[true,true]];
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
  } finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});
