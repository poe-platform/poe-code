import { createHook } from "node:async_hooks";
import {rangeFileSystem} from '../../testing/fuse.js';
import { describe, expect, it, vi } from "vitest";
import { PdfFileSource } from "../source.js";
import { CosByteLexer, CosRangeLexer, type CosToken } from "./lexer.js";

function backend(size: number, byteAt: (offset: number) => number, chunkBytes = 7) {
  const scratch = new Uint8Array(chunkBytes);
  const read = vi.fn(async (offset: number, length: number) => {
    const count = Math.min(length, size - offset);
    for (let i = 0; i < count; i++) scratch[i] = byteAt(offset + i);
    return scratch.subarray(0, count);
  });
  const close = vi.fn(async () => {});
  const fs = rangeFileSystem(()=>(size),read,close);
  return { fs, read, close, chunkBytes };
}

const samples = [
  "% comment\r\n<< /Type /Ca#74alog /Values [true false null 1 -2.3 1e-7ET] >>",
  "(outer(inner) escaped\\(\\)\\\\ \\123 \\7 \\n line\\\r\nnext) <a bc 123> /caf#C3#A9",
  "--7 -.7 -\r\n7 205--.5 1E+8 -.5e2 12Tf 20Td { } >",
  "(unterminated(inner)\r\n/Next 2 >>",
  "/empty/ /bad#xx /trailing# <0z1> (unterminated",
];

it("does not suspend resident token parsing through an internal async driver", async () => {
  const bytes = new TextEncoder().encode("12 /Name true null ET ".repeat(20));
  const source = { size: bytes.length, chunkBytes: bytes.length, async read(at: number, count: number) { return bytes.slice(at, at + count); } };
  const lexer = new CosRangeLexer(source), expected = new CosByteLexer(bytes);
  // Fill the source window before counting resident tokens.
  expect(await lexer.nextToken()).toEqual(expected.nextToken());
  let promises = 0;
  const tokens: (CosToken | undefined)[] = [];
  const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
  try {
    hook.enable();
    for (let i = 0; i < 100; i++) tokens.push(await lexer.nextToken());
  } finally { hook.disable(); }
  for (const token of tokens) expect(token).toEqual(expected.nextToken());
  // The public async call and its consumer remain; resident grammar work does
  // not need another promise and continuation for every token.
  expect(promises).toBeLessThan(250);
});

it("releases the cursor after a resident token fails and checks resident cancellation", async () => {
  const bytes = new TextEncoder().encode("12 (too long) 34");
  const read = vi.fn(async (at: number, count: number) => bytes.slice(at, at + count));
  const controller = new AbortController();
  const lexer = new CosRangeLexer({ size: bytes.length, chunkBytes: bytes.length, read }, {
    maxTokenBytes: 4, signal: controller.signal
  });
  expect(await lexer.nextToken()).toMatchObject({ kind: "number", value: 12 });
  await expect(lexer.nextToken()).rejects.toMatchObject({ code: "E_LIMIT" });
  lexer.offset = bytes.length - 2;
  expect(await lexer.nextToken()).toMatchObject({ kind: "number", value: 34 });
  lexer.offset = 0;
  const reason = new Error("resident token cancelled");
  controller.abort(reason);
  await expect(lexer.nextToken()).rejects.toBe(reason);
  expect(read).toHaveBeenCalledOnce();
});

it.each(["number", "keyword", "name"])("scans long %s tokens without a generator dispatch per cached byte", async kind => {
  const length = 16384, chunkBytes = 1024;
  const bytes = new TextEncoder().encode((kind === "name" ? "/" : "") + (kind === "number" ? "0" : "z").repeat(length) + " ET");
  const source = { size: bytes.length, chunkBytes, async read(at: number, count: number) { return bytes.subarray(at, at + count); } };
  const lexer = new CosRangeLexer(source, { compactNumbers: true, compactKeywords: true });
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next;
  let calls = 0;
  prototype.next = function (...args) { calls++; return next.apply(this, args); };
  let token: CosToken | undefined;
  try { token = await lexer.nextToken(); }
  finally { prototype.next = next; }
  expect(token).toMatchObject({ kind, span: { start: 0, end: length + (kind === "name" ? 1 : 0) } });
  if (kind === "number") expect(token).toMatchObject({ value: 0, raw: "0" });
  else if (kind === "name") expect(token).toMatchObject({ decoded: "z".repeat(length), rawBytes: new TextEncoder().encode("z".repeat(length)) });
  else expect(token).toMatchObject({ value: "z".repeat(64) + "…", truncated: true });
  expect(calls).toBeLessThan(256);
  expect(await lexer.nextToken()).toMatchObject({ kind: "keyword", value: "ET" });
});

it.each(["string", "hex-string", "comment", "whitespace"])("scans resident %s bytes without per-byte generator dispatch", async kind => {
  const length = 16384, chunkBytes = 1024;
  const text = kind === "string" ? "(" + "z".repeat(length) + ")"
    : kind === "hex-string" ? "<" + "7a".repeat(length) + ">"
    : kind === "comment" ? "%" + "z".repeat(length) + "\n" : " ".repeat(length);
  const bytes = new TextEncoder().encode(text + " ET");
  const source = { size: bytes.length, chunkBytes, async read(at: number, count: number) { return bytes.subarray(at, at + count); } };
  const lexer = new CosRangeLexer(source);
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next;
  let calls = 0;
  prototype.next = function (...args) { calls++; return next.apply(this, args); };
  let token: CosToken | undefined;
  try { token = await lexer.nextToken(); }
  finally { prototype.next = next; }
  if (kind === "string" || kind === "hex-string") {
    expect(token).toMatchObject({ kind, bytes: new TextEncoder().encode("z".repeat(length)), span: { start: 0, end: text.length } });
    expect(await lexer.nextToken()).toMatchObject({ kind: "keyword", value: "ET" });
  } else expect(token).toMatchObject({ kind: "keyword", value: "ET" });
  expect(calls).toBeLessThan(512);
});

it("decodes resident octal escapes without per-digit generator dispatch", () => {
  const lexer = new CosByteLexer(new TextEncoder().encode("(" + "\\123\\4\\56".repeat(1000) + ")"));
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next;
  let calls = 0;
  prototype.next = function (...args) { calls++; return next.apply(this, args); };
  let token: CosToken | undefined;
  try { token = lexer.nextToken(); }
  finally { prototype.next = next; }
  expect(token).toMatchObject({ kind: "string", bytes: Uint8Array.from({ length: 3000 }, (_, i) => [83, 4, 46][i % 3]!) });
  expect(calls).toBeLessThan(32);
});

it("reads short resident numbers without repeatedly entering byte generators", () => {
  const lexer = new CosByteLexer(new TextEncoder().encode("12 ".repeat(1000)));
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next;
  let calls = 0, count = 0;
  prototype.next = function (...args) { calls++; return next.apply(this, args); };
  try { while (lexer.nextToken()) count++; }
  finally { prototype.next = next; }
  expect(count).toBe(1000);
  expect(calls).toBeLessThan(5000);
});

it("resets UTF-8 and BOM decoding between names across input windows", async () => {
  const text = "/#C3 /#A9 /#EF#BB#BFName /#EF#BB#BFOther /caf#C3#A9 /#00#FF /bad#xx";
  const bytes = new TextEncoder().encode(text);
  const source = { size: bytes.length, chunkBytes: 2, async read(at: number, count: number) { return bytes.slice(at, at + count); } };
  const range = new CosRangeLexer(source), buffered = new CosByteLexer(bytes);
  const expected = ["�", "�", "Name", "Other", "café", "\0�", "bad#xx"];
  for (const decoded of expected) {
    const token = await range.nextToken();
    expect(token).toEqual(buffered.nextToken());
    expect(token).toMatchObject({ kind: "name", decoded });
  }
  expect(await range.nextToken()).toBeUndefined();
});

describe("retained range COS lexer", () => {
  it.each(samples)("matches buffered token semantics across tiny ranges: %j", async text => {
    const bytes = new TextEncoder().encode(text);
    const file = backend(bytes.length, offset => bytes[offset]!);
    const source = await PdfFileSource.open(file.fs, "/input.pdf", { chunkBytes: 7, cacheBytes: 14 });
    const range = new CosRangeLexer(source);
    const buffered = new CosByteLexer(bytes);
    const retained: CosToken[] = [];
    while (true) {
      const expected = buffered.nextToken();
      const actual = await range.nextToken();
      expect(actual).toEqual(expected);
      if (!actual) break;
      retained.push(actual);
    }
    range.offset = 0;
    expect(await range.nextToken()).toEqual(retained[0]);
    expect(file.read.mock.calls.every(([, length]) => length <= 7)).toBe(true);

    expect(file.close).not.toHaveBeenCalled();
    await source.close();
  });

  it("seeks into a generated large file without reading its prefix or retaining it", async () => {
    const start = 2 ** 30;
    const tail = new TextEncoder().encode("/Tail (owned) 42");
    const file = backend(start + tail.length, offset => offset < start ? 32 : tail[offset - start]!);
    const source = await PdfFileSource.open(file.fs, "/large.pdf", { chunkBytes: 7, cacheBytes: 14 });
    const lexer = new CosRangeLexer(source, { start });
    const name = await lexer.nextToken();
    const value = await lexer.nextToken();
    expect(await lexer.nextToken()).toMatchObject({ kind: "number", value: 42 });
    expect(name).toMatchObject({ kind: "name", decoded: "Tail", rawBytes: new TextEncoder().encode("Tail") });
    expect(value).toMatchObject({ kind: "string", bytes: new TextEncoder().encode("owned") });
    expect(file.read.mock.calls.every(([offset]) => offset >= start - 6)).toBe(true);
    await source.close();
  });

  it("checks token limits and observes cancellation without owning the source", async () => {
    const bytes = new TextEncoder().encode("(abcdefghijklmnopqrstuvwxyz) /Next");
    const file = backend(bytes.length, offset => bytes[offset]!);
    const source = await PdfFileSource.open(file.fs, "/input.pdf", { chunkBytes: 7, cacheBytes: 14 });
    const lexer = new CosRangeLexer(source, { maxTokenBytes: 4 });
    await expect(lexer.nextToken()).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(file.read).toHaveBeenCalledTimes(1);
    const controller = new AbortController();
    const cancelled = new CosRangeLexer(source, { signal: controller.signal });
    const failure = new Error("cancelled");
    controller.abort(failure);
    await expect(cancelled.nextToken()).rejects.toBe(failure);
    expect(file.read).toHaveBeenCalledTimes(1);
    expect(file.close).not.toHaveBeenCalled();
    await source.close();
  });

  it("respects an explicit end offset even during numeric lookahead", async () => {
    const bytes = new TextEncoder().encode("--7");
    const file = backend(bytes.length, offset => bytes[offset]!);
    const source = await PdfFileSource.open(file.fs, "/input.pdf", { chunkBytes: 7, cacheBytes: 14 });
    const lexer = new CosRangeLexer(source, { end: 1 });
    expect(await lexer.nextToken()).toMatchObject({ kind: "number", value: 0, span: { start: 0, end: 1 } });
    expect(await lexer.nextToken()).toBeUndefined();
    await source.close();
  });
  it("charges escaped name bytes instead of bypassing the token budget", async () => {
    const bytes = new TextEncoder().encode("/#61#62#63#64 /Next");
    const file = backend(bytes.length, offset => bytes[offset]!);
    const source = await PdfFileSource.open(file.fs, "/input.pdf", { chunkBytes: 7, cacheBytes: 14 });
    await expect(new CosRangeLexer(source, { maxTokenBytes: 4 }).nextToken()).rejects.toMatchObject({ code: "E_LIMIT" });
    await source.close();
  });

  it("does not prefetch later tokens and rejects concurrent cursor mutation", async () => {
    const bytes = new TextEncoder().encode("12 Tf 20 Td");
    const file = backend(bytes.length, offset => bytes[offset]!);
    const original = file.read.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    file.read.mockImplementationOnce(async (offset, length) => { await gate; return original(offset, length); });
    const source = await PdfFileSource.open(file.fs, "/input.pdf", { chunkBytes: 7, cacheBytes: 14 });
    const lexer = new CosRangeLexer(source);
    const pending = lexer.nextToken();
    await expect(lexer.nextToken()).rejects.toThrow("pending");
    expect(() => { lexer.offset = 0; }).toThrow("pending");
    release();
    expect(await pending).toMatchObject({ kind: "number", value: 12 });
    const reads = file.read.mock.calls.length;
    await Promise.resolve();
    expect(file.read).toHaveBeenCalledTimes(reads);
    await source.close();
  });

  it("skips a generated long comment with only bounded byte allocations", async () => {
    const size = 128 * 1024;
    const file = backend(size + 2, offset => offset === 0 ? 37 : offset < size ? 120 : offset === size ? 10 : 48, 256);
    const source = await PdfFileSource.open(file.fs, "/comment.pdf", { chunkBytes: 256, cacheBytes: 512 });
    const Original = Uint8Array;
    vi.stubGlobal("Uint8Array", new Proxy(Original, {
      construct(target, args) {
        if (typeof args[0] === "number" && args[0] > 256) throw new Error("unbounded allocation");
        return Reflect.construct(target, args);
      },
    }));
    try {
      const lexer = new CosRangeLexer(source, { maxTokenBytes: 1 });
      expect(await lexer.nextToken()).toMatchObject({ kind: "number", value: 0 });
      expect(await lexer.nextToken()).toBeUndefined();
    } finally { vi.unstubAllGlobals(); await source.close(); }
  });

  it("preserves read failures and cancellation during a range refill", async () => {
    const file = backend(100, () => 32);
    const source = await PdfFileSource.open(file.fs, "/input.pdf", { chunkBytes: 7, cacheBytes: 14 });
    const failure = new Error("backend read failed");
    file.read.mockRejectedValueOnce(failure);
    await expect(new CosRangeLexer(source).nextToken()).rejects.toBe(failure);
    const controller = new AbortController();
    file.read.mockImplementationOnce(async () => {
      controller.abort(failure);
      return new Uint8Array(7);
    });
    await expect(new CosRangeLexer(source, { signal: controller.signal }).nextToken()).rejects.toBe(failure);
    expect(file.close).not.toHaveBeenCalled();
    await source.close();
    expect(file.close).toHaveBeenCalledTimes(1);
  });

  it("retains known-command splitting across windows", async () => {
    const bytes = new TextEncoder().encode("qQBTET");
    const file = backend(bytes.length, offset => bytes[offset]!, 1);
    const source = await PdfFileSource.open(file.fs, "/input.pdf", { chunkBytes: 1, cacheBytes: 2 });
    const commands = new Set(["q", "Q", "B", "BT", "E", "ET"]);
    const range = new CosRangeLexer(source, { knownCommands: commands });
    const buffered = new CosByteLexer(bytes, 0, bytes.length, Infinity, commands);
    for (let i = 0; i < 5; i++) expect(await range.nextToken()).toEqual(buffered.nextToken());
    await source.close();
  });

});

it.each(["/abcdef", "<aabbcc>", "(abcdef)", "123456", "keyword"])("admits retained token growth before returning %s",async text=>{
 const bytes=new TextEncoder().encode('% comment\n'+text),file=backend(bytes.length,i=>bytes[i]!),source=await PdfFileSource.open(file.fs,'/input',{chunkBytes:7,cacheBytes:14}),failure=new Error('token owner rejected');
 let admitted=0;
 try{const lexer=new CosRangeLexer(source,{onTokenAllocation(size){admitted+=size;if(admitted>64)throw failure;}});await expect(lexer.nextToken()).rejects.toBe(failure);expect(admitted).toBeLessThanOrEqual(96);}finally{await source.close();}
});
it("does not admit skipped comments as resident token storage",async()=>{
 const file=backend(131072,i=>i%4096===0?37:i%4096===4095?10:120,4096),source=await PdfFileSource.open(file.fs,'/input',{chunkBytes:4096,cacheBytes:4096}),admit=vi.fn();
 try{expect(await new CosRangeLexer(source,{onTokenAllocation:admit}).nextToken()).toBeUndefined();expect(admit).not.toHaveBeenCalled();}finally{await source.close();}
});

it("bounds numeric spelling scratch for retained tokens without limiting their length",async()=>{
 const length=131072;let admitted=0;
 const source={size:length+1,chunkBytes:4096,async read(position:number,count:number){return Uint8Array.from({length:count},(_,i)=>position+i===length?55:48);}};
 const lexer=new CosRangeLexer(source,{compactNumbers:true,onTokenAllocation:bytes=>{admitted+=bytes;}});
 const token=await lexer.nextToken();
 expect(token).toMatchObject({kind:"number",value:7,isInteger:true,span:{start:0,end:length+1}});
 expect(token?.kind==="number"?token.raw.length:Infinity).toBeLessThanOrEqual(2048);
 expect(admitted).toBeLessThanOrEqual(32768);
});


it("preserves binary64 rounding, underflow, exponent repair and grammar with bounded number spellings",async()=>{
 const halfway="1.00000000000000011102230246251565404236316680908203125";
 const subnormal="0."+(5n**1075n).toString().padStart(1075,"0");
 const samples=["--7","-.7","-\r\n7","205--.5","1E+8","-.5e2","-0", "+.0",
  "0".repeat(4096)+"17", "-"+"0".repeat(4096)+".0", "0."+"0".repeat(4096)+"7e4097",
  "7"+"0".repeat(4096)+"e-4096", "1e-"+"9".repeat(4096), "0e"+"9".repeat(4096),
  halfway+"0".repeat(4096),halfway+"0".repeat(4096)+"1",
  subnormal+"0".repeat(4096),subnormal+"0".repeat(4096)+"1",
  "1.7976931348623157"+"0".repeat(4096)+"e308"];
 for(let i=0;i<32;i++){
  let digits="";let state=i+1;
  for(let at=0;at<3072;at++){state=(Math.imul(state,1664525)+1013904223)>>>0;digits+=String(state%10);}
  samples.push((i%2?"-":"")+digits+"e-"+(2800+i*10));
 }
 for(const spelling of samples){
  const bytes=new TextEncoder().encode(spelling+" ET"),source={size:bytes.length,chunkBytes:4096,async read(at:number,n:number){return bytes.subarray(at,at+n);}};
  const buffered=new CosByteLexer(bytes),retained=new CosRangeLexer(source,{compactNumbers:true});
  const expected=buffered.nextToken(),actual=await retained.nextToken();
  expect(actual?.kind).toBe("number");expect(expected?.kind).toBe("number");
  if(actual?.kind!=="number"||expected?.kind!=="number")throw new Error("Missing number");
  expect(actual.value).toBe(expected.value);expect(actual.isInteger).toBe(expected.isInteger);expect(actual.span).toEqual(expected.span);
  expect(actual.raw.length).toBeLessThanOrEqual(2048);
  expect(await retained.nextToken()).toEqual(buffered.nextToken());
 }
});

it("preserves number errors, admission, backing failures and cancellation in compact mode",async()=>{
 for(const spelling of ["1"+"0".repeat(4096),"1e"+"9".repeat(4096),"-.x"]){
  const bytes=new TextEncoder().encode(spelling),source={size:bytes.length,chunkBytes:4096,async read(at:number,n:number){return bytes.subarray(at,at+n);}};
  let code:unknown;try{new CosByteLexer(bytes).nextToken();}catch(error){code=(error as {code:unknown}).code;}
  await expect(new CosRangeLexer(source,{compactNumbers:true}).nextToken()).rejects.toMatchObject({code});
 }
 const source={size:131072,chunkBytes:4096,async read(_at:number,n:number){return new Uint8Array(n).fill(48);}};
 await expect(new CosRangeLexer(source,{compactNumbers:true,maxTokenBytes:4096}).nextToken()).rejects.toMatchObject({code:"E_LIMIT"});
 const reason=new Error("backing failure");
 await expect(new CosRangeLexer({...source,async read(){throw reason;}},{compactNumbers:true}).nextToken()).rejects.toBe(reason);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(reason),0);
 try{await expect(new CosRangeLexer({...source,size:4096*1024},{compactNumbers:true,signal:controller.signal}).nextToken()).rejects.toBe(reason);}
 finally{clearTimeout(timer);}
});

it("bounds unrecognized keyword scratch without shortening its source span",async()=>{
 const length=131073;let admitted=0;
 const source={size:length,chunkBytes:4096,async read(_position:number,count:number){return new Uint8Array(count).fill(122);}};
 const token=await new CosRangeLexer(source,{compactKeywords:true,onTokenAllocation:bytes=>{admitted+=bytes;}}).nextToken();
 expect(token?.kind).toBe("keyword");if(token?.kind!=="keyword")throw new Error("Missing keyword");
 expect(token.span).toEqual({start:0,end:length});expect(token.value.length).toBeLessThanOrEqual(65);
 expect(admitted).toBeLessThanOrEqual(4096);
 const original=await new CosRangeLexer(source).nextToken();
 expect(original?.kind==="keyword"?original.value.length:0).toBe(length);
});

it("preserves recognized keywords, caller commands and token boundaries in compact keyword mode",async()=>{
 const command="A".repeat(128),unknown="z".repeat(4096),text=`true false null endobj ${unknown} ${command}Q /After`;
 const bytes=new TextEncoder().encode(text),source={size:bytes.length,chunkBytes:7,async read(at:number,n:number){return bytes.subarray(at,at+n);}},knownCommands=new Set([command,"Q"]);
 const compact=new CosRangeLexer(source,{compactKeywords:true,knownCommands}),buffered=new CosByteLexer(bytes,0,bytes.length,Infinity,knownCommands);
 for(;;){
  const actual=await compact.nextToken(),expected=buffered.nextToken();
  if(expected?.kind==="keyword"&&expected.value===unknown){expect(actual).toMatchObject({kind:"keyword",truncated:true,span:expected.span});if(actual?.kind!=="keyword")throw new Error("Missing keyword");expect(actual.value.length).toBe(129);expect(knownCommands.has(actual.value)).toBe(false);}
  else expect(actual).toEqual(expected);
  if(!expected)break;
 }
});

it("preserves byte limits, source failures and timer cancellation for compact keywords",async()=>{
 const source={size:131072,chunkBytes:4096,async read(_at:number,n:number){return new Uint8Array(n).fill(122);}};
 await expect(new CosRangeLexer(source,{compactKeywords:true,maxTokenBytes:4096}).nextToken()).rejects.toMatchObject({code:"E_LIMIT"});
 const reason=new Error("keyword backing failed");
 await expect(new CosRangeLexer({...source,async read(){throw reason;}},{compactKeywords:true}).nextToken()).rejects.toBe(reason);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(reason),0);
 try{await expect(new CosRangeLexer({...source,size:4096*1024},{compactKeywords:true,signal:controller.signal}).nextToken()).rejects.toBe(reason);}
 finally{clearTimeout(timer);}
});
