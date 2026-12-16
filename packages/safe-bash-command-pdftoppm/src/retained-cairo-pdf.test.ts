import { mkdirFusePath, readFuseFile, readFuseDirectory, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import {expect,it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {PdfDocument,cosArray,cosNumber,dictSet,cosDict,cosName,cosString} from "@poe-code/pdf-ast";
import {createCommandArguments} from "safe-bash-contracts";
import {createPdftocairoCommand,runPdftocairoCli,runPdftocairoCliSync} from "./index.js";
import {readFileSync} from "node:fs";
function input(form=false){const doc=PdfDocument.create();doc.setTitle("Title");doc.setAuthor("Author");doc.setSubject("Subject");doc.setKeywords("Keywords");doc.setCreator("Creator");doc.setProducer("Producer");
 for(let i=0;i<3;i++){const page=doc.addPage([120+i*10,160]);page.drawText(`Page ${i+1}`,{x:10,y:100});if(i===1)dictSet(page.pageDict,"Rotate",cosNumber(90));if(i===2)dictSet(page.pageDict,"CropBox",cosArray([2,3,90,130].map(v=>cosNumber(v))));
 if(form){const ref=doc.cos.allocateObject(cosDict({FT:cosName("Tx"),T:cosString(`field${i}`),V:cosString("value"),Subtype:cosName("Widget"),Rect:cosArray([10,20,60,40].map(v=>cosNumber(v)))}));dictSet(page.pageDict,"Annots",cosArray([ref]));const root=doc.cos.resolveDict(doc.cos.rootRef)!;const current=doc.cos.resolveDict(root.entries.find(e=>e.key.decoded==="AcroForm")?.value);if(current)(current.entries.find(e=>e.key.decoded==="Fields")!.value as ReturnType<typeof cosArray>).items.push(ref);else dictSet(root,"AcroForm",cosDict({Fields:cosArray([ref])}));}}
 return doc.save();}
async function fixture(bytes:Uint8Array,args:string[],stdin=false){const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");await writeFuseFile(fs, "/in.pdf", bytes);let stderr="";const stdout:Uint8Array[]=[];const controller=new AbortController();
 const guarded=new Proxy(fs,{get(owner,key){if(key==="readFile"||key==="writeFile")return()=>{throw new Error("whole-file I/O forbidden");};const value=Reflect.get(owner,key);return typeof value==="function"?value.bind(owner):value;}});const carrier=createCommandArguments(args);
 return {fs,stdout,controller,error:()=>stderr,context:{command:"pdftocairo",args:carrier.args,argumentValues:carrier,cwd:"/",env:{TMPDIR:"/scratch"},fs:guarded,signal:controller.signal,stdin:(async function*():AsyncGenerator<Uint8Array,void,unknown>{if(stdin){const buffer=new Uint8Array(47);for(let at=0;at<bytes.length;at+=47){const size=Math.min(47,bytes.length-at);buffer.set(bytes.subarray(at,at+size));yield buffer.subarray(0,size);}}})(),stdout:{async write(bytes:Uint8Array){expect(bytes.buffer.byteLength).toBeLessThanOrEqual(65536);await Promise.resolve();stdout.push(bytes.slice());}},stderr:{async write(bytes:Uint8Array){stderr+=new TextDecoder().decode(bytes);}}}};}
it.each([[],["-f","2","-l","3"],["-o"],["-e"],["-o","-e"],["-x","7","-y","8"],["-W","75","-H","80"],["-paper","A4"],["-paperw","90","-paperh","110"],["-paper","A4","-origpagesizes"],["-f","8"],["-q","-f","8"]].map(flags=>({flags})))("retains Cairo PDF $flags page semantics",async({flags})=>{
 const bytes=input(true),args=["-pdf",...flags,"in.pdf","out.pdf"],files=new Map([["in.pdf",bytes]]),expected=await runPdftocairoCli(args,files),f=await fixture(bytes,args);
 expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(expected.exitCode);expect(f.error()).toBe(expected.stderr);if(files.has("out.pdf")){
  const actual=PdfDocument.load(await readFuseFile(f.fs, "/out.pdf")),wanted=PdfDocument.load(files.get("out.pdf")!);
  expect(actual.pageCount).toBe(wanted.pageCount);expect(actual.getMetadata()).toEqual(wanted.getMetadata());
  for(let index=0;index<actual.pageCount;index++){
   expect(actual.getPage(index).getSize()).toEqual(wanted.getPage(index).getSize());
   expect(actual.getPage(index).renderToBitmap({scale:0.25})).toEqual(wanted.getPage(index).renderToBitmap({scale:0.25}));
  }
 }expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
});
it("retains reused stdin and slow stdout",async()=>{const bytes=input(),args=["-pdf","-","-"],expected=await runPdftocairoCli(args,new Map([["-",bytes]])),f=await fixture(bytes,args,true);expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);expect(new Uint8Array(Buffer.concat(f.stdout))).toEqual(expected.stdoutBytes);expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);});
it("admits input before reading and cleans up on sink failure",async()=>{const bytes=input(),f=await fixture(bytes,["-pdf","in.pdf","-"]);await expect(createPdftocairoCommand({limits:{maxInputBytes:bytes.length-1}}).execute(f.context)).rejects.toThrow();const reason=new Error("sink failed");f.context.stdout.write=async()=>{throw reason;};await expect(createPdftocairoCommand().execute(f.context)).rejects.toBe(reason);expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);});
it.each([[],["-upw","reader"],["-opw","owner"],["-q"]].map(flags=>({flags})))("preserves encryption $flags",async({flags})=>{const doc=PdfDocument.create();doc.addPage([40,50]);const bytes=doc.save({encrypt:{userPassword:"reader",ownerPassword:"owner"}}),args=["-pdf",...flags,"in.pdf","-"],expected=await runPdftocairoCli(args,new Map([["in.pdf",bytes]])),f=await fixture(bytes,args);expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(expected.exitCode);expect(f.error()).toBe(expected.stderr);if(expected.stdoutBytes)expect(new Uint8Array(Buffer.concat(f.stdout))).toEqual(expected.stdoutBytes);expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);});
it.each(["empty","invalid","missing"])("preserves %s input diagnostics",async mode=>{const bytes=new TextEncoder().encode(mode==="invalid"?"not a PDF":""),args=["-pdf",mode==="missing"?"missing.pdf":"in.pdf","-"],expected=await runPdftocairoCli(args,new Map([["in.pdf",bytes]])),f=await fixture(bytes,args);expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(expected.exitCode);expect(f.error()).toBe(expected.stderr);expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);});
it("keeps publication errors visible with quiet enabled",async()=>{const f=await fixture(input(),["-pdf","-q","in.pdf","missing/out"]);expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(2);expect(f.error()).toBe("Error opening output file missing/out\n");expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);});
it("cancels reused stdin without publishing and retires the producer",async()=>{const bytes=input(),f=await fixture(bytes,["-pdf","-","out.pdf"],true),reason=new Error("cancelled");let closed=false;f.context.stdin=(async function*(){try{yield bytes.subarray(0,31);f.controller.abort(reason);yield bytes.subarray(31);}finally{closed=true;}})();await expect(createPdftocairoCommand().execute(f.context)).rejects.toBe(reason);expect(closed).toBe(true);expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);await expect(statFusePath(f.fs, "/out.pdf")).rejects.toMatchObject({code:"ENOENT"});});
it.each([16,32])("copies %i repeated large page streams through bounded awaited writes",async count=>{
 const {cosStream}=await import("@poe-code/pdf-ast"),doc=PdfDocument.create(),payload=new TextEncoder().encode("% reused content\n".repeat(8192)),stream=doc.cos.allocateObject(cosStream(payload,{compress:false}));for(let i=0;i<count;i++)dictSet(doc.addPage([40,50]).pageDict,"Contents",stream);
 const f=await fixture(doc.save(),["-pdf","in.pdf","-"]);let pending=0,writes=0,output=0;const original=f.context.fs;
 f.context.fs=new Proxy(original,{get(owner,key){if(key==="write") return async(...args:Parameters<NonNullable<FuseFileSystem["write"]>>)=>{expect(pending).toBe(0);expect(args[3].buffer.byteLength).toBeLessThanOrEqual(65536);pending+=args[3].length;writes++;try{await Promise.resolve();return await owner.write!(...args);}finally{pending-=args[3].length;}};const value=Reflect.get(owner,key);return typeof value==="function"?value.bind(owner):value;}});
 f.context.stdout.write=async bytes=>{expect(bytes.buffer.byteLength).toBeLessThanOrEqual(65536);expect(pending).toBe(0);pending+=bytes.length;await Promise.resolve();output+=bytes.length;pending-=bytes.length;};expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);expect(output).toBeGreaterThan(payload.length*count);expect(writes).toBeGreaterThan(count);expect(pending).toBe(0);expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
});
it("preserves existing output after a backing write failure",async()=>{
 const f=await fixture(input(),["-pdf","in.pdf","out.pdf"]),reason=new Error("backing failed");await writeFuseFile(f.fs, "/out.pdf",new TextEncoder().encode("old"));const original=f.context.fs;
 f.context.fs=new Proxy(original,{get(owner,key){if(key==="write") return async()=>{throw reason;};const value=Reflect.get(owner,key);return typeof value==="function"?value.bind(owner):value;}});
 await expect(createPdftocairoCommand().execute(f.context)).rejects.toBe(reason);expect(new TextDecoder().decode(await readFuseFile(f.fs, "/out.pdf"))).toBe("old");expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
});

for(const format of ['ps','eps'])it.each([[],['-f','2','-l','3'],['-o'],['-e'],['-o','-e'],['-x','7','-y','8'],['-W','75','-H','80'],['-paper','A4'],['-f','8']].map(flags=>({flags})))(`retains Cairo ${format} $flags bytes`,async({flags})=>{
 const bytes=input(),args=[`-${format}`,'-r','36',...flags,'in.pdf',`out.${format}`],files=new Map([['in.pdf',bytes]]),expected=await runPdftocairoCli(args,files),f=await fixture(bytes,args);
 expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(expected.exitCode);expect(f.error()).toBe(expected.stderr);if(files.has(`out.${format}`))expect(await readFuseFile(f.fs, `/out.${format}`)).toEqual(files.get(`out.${format}`));expect(await readFuseDirectory(f.fs, '/scratch')).toEqual([]);
});
for(const format of ['ps','eps'])it(`streams ${format} from reused stdin and cleans sink failures`,async()=>{
 const bytes=input(),args=[`-${format}`,'-r','36','-f','2','-l','2','-','-'],expected=await runPdftocairoCli(args,new Map([['-',bytes]])),f=await fixture(bytes,args,true);
 expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);expect(new Uint8Array(Buffer.concat(f.stdout))).toEqual(expected.stdoutBytes);expect(await readFuseDirectory(f.fs, '/scratch')).toEqual([]);
 const failure=await fixture(bytes,[`-${format}`,'-r','36','-f','2','-l','2','in.pdf','-']),reason=new Error('sink failed');failure.context.stdout.write=async()=>{throw reason;};await expect(createPdftocairoCommand().execute(failure.context)).rejects.toBe(reason);expect(await readFuseDirectory(failure.fs, '/scratch')).toEqual([]);
});

it.each([
 [], ["-f","1","-l","2"], ["-l","99"],
 ["-f","1","-l","2","-e"], ["-o"], ["-o","-e"], ["-q"],
].map(flags=>({flags})))("rejects retained multi-page EPS $flags before publication",async({flags})=>{
 const bytes=new Uint8Array(readFileSync(new URL("./fixtures/eps-range.pdf",import.meta.url)));
 for(const output of ["out.eps","-"]){
  const f=await fixture(bytes,["-eps","-r","72",...flags,"in.pdf",output]);
  const existing=new TextEncoder().encode("KEEP");await writeFuseFile(f.fs,"/out.eps",existing);
  expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(99);
  expect(f.error()).toBe("EPS files can only contain one page.\n");
  expect(f.stdout).toEqual([]);
  expect(await readFuseFile(f.fs,"/out.eps")).toEqual(existing);
  expect(await readFuseFile(f.fs,"/in.pdf")).toEqual(bytes);
  expect(await readFuseDirectory(f.fs,"/scratch")).toEqual([]);
 }
});

it.each([
 ["-f","2","-l","2"], ["-f","2","-l","99"], ["-f","2"], ["-f","2","-e"],
].map(flags=>({flags})))("retains the single clamped EPS page $flags",async({flags})=>{
 const bytes=new Uint8Array(readFileSync(new URL("./fixtures/eps-range.pdf",import.meta.url)));
 for(const output of ["out.eps","-"]){
  const f=await fixture(bytes,["-eps","-r","72",...flags,"in.pdf",output]);
  expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);
  expect(f.error()).toBe("");
  const text=new TextDecoder().decode(output==="-"?new Uint8Array(Buffer.concat(f.stdout)):await readFuseFile(f.fs,"/out.eps"));
  expect(text).toContain("%%Pages: 1\n");
  expect(text).toContain("0 0 1 setrgbcolor");
  expect(text).toContain("60 0 rlineto 0 40 rlineto");
  expect(text).not.toContain("colorimage");
  expect(await readFuseDirectory(f.fs,"/scratch")).toEqual([]);
 }
});


it.each(["a4", "Letter"])("rejects invalid paper %s before retained output publication", async paper => {
 const f=await fixture(input(),["-pdf","-paper",paper,"in.pdf","out.pdf"]);
 expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(99);
 expect(f.error()).toBe("Invalid paper size\n");
 await expect(statFusePath(f.fs, "/out.pdf")).rejects.toMatchObject({code:"ENOENT"});
 const existing=new TextEncoder().encode("existing output");
 await writeFuseFile(f.fs, "/out.pdf",existing);
 expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(99);
 expect(await readFuseFile(f.fs, "/out.pdf")).toEqual(existing);
 expect(f.stdout).toEqual([]);
 expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
});

it.each([
 ["-paperw", "300"],
 ["-paperh", "400"],
 ["-paper", "A4", "-paperw", "300"],
])("rejects an unpaired paper dimension before retained publication %j", async (...flags) => {
 for (const existingOutput of [false, true]) {
  const f = await fixture(input(), ["-pdf", ...flags, "in.pdf", "out.pdf"]);
  const existing = new Uint8Array([1, 2, 3]);
  if (existingOutput) await writeFuseFile(f.fs, "/out.pdf", existing);
  expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(99);
  expect(f.error()).toBe("Error: both -paperw and -paperh must be specified.\n");
  if (existingOutput) expect(await readFuseFile(f.fs, "/out.pdf")).toEqual(existing);
  else await expect(statFusePath(f.fs, "/out.pdf")).rejects.toMatchObject({code: "ENOENT"});
  expect(f.stdout).toEqual([]);
  expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
 }
});

it("orients retained PDF paper for each source page",async()=>{
 const doc=PdfDocument.create();doc.addPage([216,144]);doc.addPage([144,216]);
 const f=await fixture(doc.save(),["-pdf","-paper","A4","in.pdf","-"]);
 expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);
 const output=PdfDocument.load(new Uint8Array(Buffer.concat(f.stdout)));
 expect(output.getPage(0).getSize()).toEqual({width:842,height:595});
 expect(output.getPage(1).getSize()).toEqual({width:595,height:842});
});

for(const format of ['ps','eps'])it(`retains image-only and clipped vector paints in ${format}`,async()=>{
 const {readFileSync}=await import('node:fs');
 const doc=PdfDocument.create(),page=doc.addPage([20,20]);
 page.setRawContentStream('q 2 2 10 10 re W n 1 0 0 rg 0 0 20 20 re f Q 0 0 1 RG 1 w 1 1 m 18 18 l S');
 for(const bytes of [doc.save(),new Uint8Array(readFileSync(new URL('./fixtures/pdf-ast/pdfjs-cmykjpeg.pdf',import.meta.url)))]){
  const args=[`-${format}`,'-r','18','in.pdf','-'],expected=await runPdftocairoCli(args,new Map([['in.pdf',bytes]])),f=await fixture(bytes,args);
  expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);
  expect(new Uint8Array(Buffer.concat(f.stdout))).toEqual(expected.stdoutBytes);
  expect(new TextDecoder().decode(expected.stdoutBytes)).toContain('gsave');
  expect(await readFuseDirectory(f.fs, '/scratch')).toEqual([]);
 }
});

it.each([
 {flags:[],size:200,left:50,top:50,color:[255,0,0]},
 {flags:[],rotation:90,size:200,left:50,top:50,color:[0,0,255]},
 {flags:[],rotation:180,size:200,left:50,top:50,color:[0,0,0]},
 {flags:[],rotation:270,size:200,left:50,top:50,color:[0,255,0]},
 {flags:['-x','100','-y','100'],size:200,left:50,top:50,color:[0,0,0]},
 {flags:['-r','144'],size:200,left:50,top:50,color:[255,0,0]},
 {flags:['-W','0','-H','0','-x','100','-y','100'],size:200,left:50,top:50,color:[0,0,0]},
 {flags:['-paperw','300','-paperh','300'],size:300,left:100,top:100,color:[255,0,0]},
 {flags:['-paperw','50','-paperh','50'],size:50,left:0,top:0,color:[255,0,0]},
].map(value=>({rotation:0,...value})))('selects and centers the PDF crop $flags rotation=$rotation',async({flags,size,left,top,color,rotation})=>{
 const doc=PdfDocument.create();doc.addPage([200,200]).setRawContentStream('1 0 0 rg 0 100 100 100 re f 0 0 1 rg 0 0 100 100 re f 0 1 0 rg 100 100 100 100 re f 0 0 0 rg 100 0 100 100 re f');
 doc.getPage(0).setRotation(rotation as 0|90|180|270);
 const bytes=doc.save(),args=['-pdf','-r','72','-W','100','-H','100',...flags,'in.pdf','-'];
 const buffered=await runPdftocairoCli(args,new Map([['in.pdf',bytes]])),f=await fixture(bytes,args);
 expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);
 for(const output of [buffered.stdoutBytes!,runPdftocairoCliSync(args,new Map([['in.pdf',bytes]])).stdoutBytes!,new Uint8Array(Buffer.concat(f.stdout))]){
  const page=PdfDocument.load(output).getPage(0);expect(page.getSize()).toEqual({width:size,height:size});
  const bitmap=page.renderToBitmap({scale:1}),cropSize=Math.min(100,size);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
   const expected=x>=left&&x<left+cropSize&&y>=top&&y<top+cropSize?color:[255,255,255];
   const actual=Array.from(bitmap.data.subarray((y*size+x)*4,(y*size+x)*4+3));
   if(actual.some((value,i)=>value!==expected[i]))throw new Error(`Pixel ${x},${y}: ${actual} expected ${expected}`);
  }
 }
 expect(await readFuseDirectory(f.fs, '/scratch')).toEqual([]);
});

for (const level of [2,3]) it(`retains PostScript level ${level}, native DPI independence and transparency fallback`, async () => {
 for (const transparent of [false,true]) {
  const doc=PdfDocument.create(),page=doc.addPage([20,20]);
  dictSet(page.pageDict,'Resources',cosDict({ExtGState:cosDict({A:cosDict({ca:cosNumber(transparent?0.5:1)})})}));
  page.setRawContentStream('0 0 1 rg 0 0 20 20 re f /A gs 1 0 0 rg 5 5 10 10 re f');
  const bytes=doc.save(),outputs=[];
  for(const dpi of ['72','144']) {
   const args=['-ps',`-level${level}`,'-r',dpi,'in.pdf','-'],f=await fixture(bytes,args);
   expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);
   expect(f.error()).toBe('');
   const output=new TextDecoder().decode(Buffer.concat(f.stdout));
   expect(output).toContain(`%%LanguageLevel: ${level}`);
   expect(output.includes('colorimage')).toBe(transparent);
   const buffered=await runPdftocairoCli(args,new Map([['in.pdf',bytes]]));
   expect(output).toBe(new TextDecoder().decode(buffered.stdoutBytes));
   expect(await readFuseFile(f.fs,'/in.pdf')).toEqual(bytes);
   expect(await readFuseDirectory(f.fs,'/scratch')).toEqual([]);
   outputs.push(output);
  }
  if(transparent)expect(outputs[0]).not.toBe(outputs[1]);else expect(outputs[0]).toBe(outputs[1]);
 }
});
