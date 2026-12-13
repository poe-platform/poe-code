import {expect,test,vi} from "vitest";
import {PdfDocument} from "../document.js";
import type {PdfDisplayList,PdfEvaluatedImage,PdfPaintOperation} from "../ast.js";
import * as raster from "./raster.js";

function drain<T>(steps:Generator<void,T,void>):T{let next=steps.next();while(!next.done)next=steps.next();return next.value;}
function scene():PdfDisplayList{
 const doc=PdfDocument.create(),page=doc.addPage([53,41]);
 page.setRawContentStream(new TextEncoder().encode('0.1 0.3 0.8 rg 0 0 53 41 re f q 3 4 43 31 re W n 0.8 0.2 0.1 rg 1 3 m 47 7 l 18 37 l h f 0.3 0.9 0.1 RG 2.7 w 0 0 m 8 49 45 -4 52 40 c S Q'));
 const list=page.evaluateDisplayList(),path=list.paths[1]!;
 const image:PdfEvaluatedImage={name:'sample',width:3,height:2,colorSpace:'DeviceRGB',bitsPerComponent:8,matrix:[27,3,2,23,11,8],decodedRgba:Uint8Array.from([255,0,0,255,0,255,0,127,0,0,255,255,255,255,0,63,255,0,255,255,0,255,255,255])};
 const operations:PdfPaintOperation[]=[...list.operations!,{kind:'image',value:image},{kind:'group',value:{alpha:.65,isolated:false,knockout:true,operations:[{kind:'path',value:{...path,blendMode:'Multiply',fillAlpha:.7}}]}},{kind:'path',value:{...path,fillColor:{r:1,g:0,b:0},softMask:{subtype:'Luminosity',operations:[{kind:'path',value:{...path,fillColor:{r:.5,g:.5,b:.5}}}],backdrop:{r:.2,g:.3,b:.4}},clipImages:[image]}}];
 return {...list,operations};
}

for(const scale of [1,1.25,2.3])for(const transparent of [false,true])test(`raster windows match page pixels at ${scale}, transparent=${transparent}`,()=>{
 const list=scene(),options={scale,transparent,background:{r:.2,g:.1,b:.6}},full=raster.renderDisplayListToBitmap(list,options);
 for(const [x,y,width,height]of [[0,0,7,9],[5,3,11,13],[full.width-9,full.height-7,9,7]]){
  const window={x:x!,y:y!,width:width!,height:height!},tile=drain(raster.renderDisplayListWindowSteps(list,window,options));
  expect(tile).toMatchObject({width,height});
  for(let row=0;row<height!;row++)expect(tile.data.subarray(row*width!*4,(row+1)*width!*4)).toEqual(full.data.subarray(((y!+row)*full.width+x!)*4,((y!+row)*full.width+x!+width!)*4));
 }
});

test('a small window does not allocate a full page or full mask surface',()=>{
 const list=scene(),large={...list,width:1000000,height:1000000},native=Uint8Array,nativeBuffer=ArrayBuffer,nativeFloat=Float32Array;
 const bounded=(constructor:typeof Uint8Array|typeof Float32Array|typeof ArrayBuffer,bytesPerElement:number)=>new Proxy(constructor,{construct(target,args){const length=typeof args[0]==='number'?args[0]*bytesPerElement:args[0]?.byteLength??0;if(length>65536)throw Error('unbounded raster allocation '+length);return Reflect.construct(target,args);}});
 vi.stubGlobal('Uint8Array',bounded(native,1));vi.stubGlobal('ArrayBuffer',bounded(nativeBuffer,1));vi.stubGlobal('Float32Array',bounded(nativeFloat,4));
 try{const tile=drain(raster.renderDisplayListWindowSteps(large,{x:1,y:999970,width:8,height:8},{scale:1}));expect(tile.data.length).toBe(256);}finally{vi.unstubAllGlobals();}
});

for (const transparent of [false, true]) test(`streamed raster operations preserve composition, transparent=${transparent}`, async () => {
 const list = scene(), window = {x: 5, y: 3, width: 11, height: 13}, options = {scale: 1.25, transparent};
 const expected = drain(raster.renderDisplayListWindowSteps(list, window, options));
 let opened = 0, closed = 0;
 const operations = async function* () {
  opened++;
  try { for (const original of list.operations!) {
   const operation = structuredClone(original);
   yield operation;
   // The source can recycle borrowed resources when the consumer advances.
   if (operation.kind === "image") operation.value.decodedRgba?.fill(0);
  } } finally { closed++; }
 };
 expect(await raster.renderOperationStreamWindow(list, operations, window, options)).toEqual(expected);
 expect(opened).toBe(transparent ? 1 : 2);
 expect(closed).toBe(opened);
});

test("streamed raster preserves backend failure despite close failure", async () => {
 const failure = new Error("backend"), cleanup = new Error("cleanup");
 const source = () => ({[Symbol.asyncIterator]() {return {
  async next(): Promise<IteratorResult<PdfPaintOperation>> {throw failure;},
  async return(): Promise<IteratorResult<PdfPaintOperation>> {throw cleanup;}
 };}});
 await expect(raster.renderOperationStreamWindow(scene(), source, {x:0,y:0,width:2,height:2}, {transparent:true})).rejects.toBe(failure);
});

test("streamed raster cancels and closes the current operation source", async () => {
 const controller = new AbortController(), failure = new Error("cancelled"); let closed = 0;
 const source = async function* () {try {
  controller.abort(failure); yield scene().operations![0]!;
 } finally {closed++;}};
 await expect(raster.renderOperationStreamWindow(scene(), source, {x:0,y:0,width:2,height:2}, {signal:controller.signal})).rejects.toBe(failure);
 expect(closed).toBe(1);
});

test("streamed raster does not reuse masks across recycled operation resources", async () => {
 const list = scene(), original = structuredClone(list.operations!.find(op => op.kind === "path" && op.value.clipPaths)!);
 if (original.kind !== "path") throw Error("missing clipped path");
 const second = structuredClone(original);
 const clip = second.value.clipPaths![0]!;
 const segments = "segments" in clip ? clip.segments : clip;
 for (const segment of segments) if ("x" in segment) Object.assign(segment, {x:segment.x + 20});
 const expected = drain(raster.renderDisplayListWindowSteps({...list,operations:[original,second]}, {x:0,y:0,width:53,height:41}, {scale:1}));
 const source = async function* () {
  const borrowed = structuredClone(original); yield borrowed;
  const clip = borrowed.value.clipPaths![0]!;
  const segments = "segments" in clip ? clip.segments : clip;
  for (const segment of segments) if ("x" in segment) Object.assign(segment, {x:segment.x + 20});
  yield borrowed;
 };
 expect(await raster.renderOperationStreamWindow(list, source, {x:0,y:0,width:53,height:41}, {scale:1})).toEqual(expected);
});

test.each([false, true])("streamed raster observes asynchronous cancellation (transparent=%s)", async transparent => {
 const controller = new AbortController(), failure = new Error("cancelled later"); let closed = 0;
 const operation = scene().operations![0]!;
 const source = async function* () {try {while (true) yield operation;} finally {closed++;}};
 const timer = setTimeout(() => controller.abort(failure), 0);
 try {
  await expect(raster.renderOperationStreamWindow(scene(), source, {x:0,y:0,width:2,height:2}, {transparent,signal:controller.signal})).rejects.toBe(failure);
  expect(closed).toBe(1);
 } finally {clearTimeout(timer);}
});

for (const height of [792, 841.89]) test(`DPI windows admit the final row at ${height} points`, async () => {
 const doc = PdfDocument.create(), page = doc.addPage([612, height]);
 const list = page.evaluateDisplayList(), dpi = 800 * 72 / height;
 const options = { dpiX: dpi, scale: dpi / 72 };
 const window = { x: 0, y: 800, width: 1, height: 1 };
 expect(drain(raster.renderDisplayListWindowSteps(list, window, options)).data).toEqual(new Uint8Array([255, 255, 255, 255]));
 expect((await raster.renderOperationStreamWindow(list, async function* () {}, window, options)).data).toEqual(new Uint8Array([255, 255, 255, 255]));
 expect(() => drain(raster.renderDisplayListWindowSteps(list, { ...window, y: 801 }, options))).toThrow("Invalid PDF raster window");
});

test.each([
 { options: { dpi: 800 * 72 / 792 }, height: 801 },
 { options: { dpiX: 800 * 72 / 792 }, height: 801 },
 { options: { dpi: 150 }, height: 1650 },
 { options: { dpi: 72 }, height: 792 },
 { options: { dpi: 150, scale: 1 }, height: 792 },
])('admits the last DPI row and rejects rows beyond the page: $options', async ({ options, height }) => {
 const doc = PdfDocument.create(), list = doc.addPage([612, 792]).evaluateDisplayList();
 const operations = async function* () {};
 const last = { x: 0, y: height - 1, width: 1, height: 1 };
 expect(drain(raster.renderDisplayListWindowSteps(list, last, options)).data).toEqual(Uint8Array.of(255, 255, 255, 255));
 expect((await raster.renderOperationStreamWindow(list, operations, last, options)).data).toEqual(Uint8Array.of(255, 255, 255, 255));
 const outside = { ...last, y: height };
 expect(() => drain(raster.renderDisplayListWindowSteps(list, outside, options))).toThrow('Invalid PDF raster window');
 await expect(raster.renderOperationStreamWindow(list, operations, outside, options)).rejects.toThrow('Invalid PDF raster window');
});

test("sizes fill scanline scratch to painted columns on a wide page", () => {
 const doc = PdfDocument.create(), page = doc.addPage([4096, 20]);
 page.drawRect({ x: 2000.125, y: 4.125, width: 3.75, height: 8.75, fill: { r: 0, g: 0, b: 0 } });
 const list = page.evaluateDisplayList(), expected = raster.renderDisplayListToBitmap(list, { scale: 1 });
 const Native = Float64Array;
 vi.stubGlobal("Float64Array", new Proxy(Native, { construct(target, args) {
  if (typeof args[0] === "number" && args[0] > 32) throw new Error("page-wide fill scratch");
  return Reflect.construct(target, args);
 } }));
 try { expect(Buffer.compare(raster.renderDisplayListToBitmap(list, { scale: 1 }).data, expected.data)).toBe(0); }
 finally { vi.unstubAllGlobals(); }
});

test("reuses bounded numeric intersections for small path scanlines", () => {
 const doc = PdfDocument.create(), page = doc.addPage([32, 32]);
 page.setRawContentStream("0 0 0 rg 2.125 2.125 m 25.875 12.875 l 5.375 29.125 l h f");
 const list = page.evaluateDisplayList(), expected = raster.renderDisplayListToBitmap(list, { scale: 1 });
 const sort = vi.spyOn(Array.prototype, "sort");
 try {
  const actual = raster.renderDisplayListToBitmap(list, { scale: 1 });
  expect(sort).not.toHaveBeenCalled();
  expect(actual).toEqual(expected);
 } finally { sort.mockRestore(); }
});

test("rasterizes resident scanline crossings without a generator dispatch per subpixel row", () => {
 const document = PdfDocument.create(), page = document.addPage([64, 64]);
 page.drawRect({ x: 0, y: 0, width: 64, height: 64, fill: { r: 0, g: 0, b: 0 } });
 const list = page.evaluateDisplayList();
 const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
 const next = prototype.next; let calls = 0;
 prototype.next = function (...args) { calls++; return next.apply(this, args); };
 let bitmap;
 try { bitmap = drain(raster.renderDisplayListWindowSteps(list, { x: 0, y: 0, width: 64, height: 64 }, { scale: 1 })); }
 finally { prototype.next = next; }
 expect(bitmap.data.every((value, index) => value === (index % 4 === 3 ? 255 : 0))).toBe(true);
 expect(calls).toBeLessThan(100);
});

test("resident paths need only bounded crossing scratch for wide scanlines", () => {
 const doc = PdfDocument.create();
 const page = doc.addPage([1000, 8]);
 page.drawRect({ x: 0, y: 0, width: 1000, height: 8, fill: { r: 0, g: 0, b: 0 } });
 const list = page.evaluateDisplayList(), native = Float64Array;
 let allocated = 0;
 vi.stubGlobal("Float64Array", new Proxy(native, { construct(target, args) {
  allocated += typeof args[0] === "number" ? args[0] * 8 : args[0]?.byteLength ?? 0;
  return Reflect.construct(target, args);
 } }));
 try {
  const bitmap = raster.renderDisplayListToBitmap(list, { scale: 1 });
  expect(bitmap.data.every((value, index) => value === (index % 4 === 3 ? 255 : 0))).toBe(true);
  expect(allocated).toBeLessThanOrEqual(2048);
 } finally { vi.unstubAllGlobals(); }
});

for (const transparent of [false, true]) test(`background initialization preserves byte conversion across work blocks, transparent=${transparent}`, () => {
 const list: PdfDisplayList = {pageIndex: 0, annotations: [], width: 129, height: 129, rotation: 0, paths: [], glyphs: [], images: [], operations: []};
 for (const background of [{r: 1, g: 1, b: 1}, {r: .2, g: .5, b: .9}, {r: -1, g: 2, b: NaN}]) {
  const program = raster.renderDisplayListWindowSteps(list, {x: 0, y: 0, width: 129, height: 129}, {scale: 1, background, transparent});
  // Initialization must remain cooperative even when the page has no paints.
  const first = program.next();
  expect(first.done).toBe(false);
  const bitmap = drain(program);
  const pixel = transparent ? new Uint8Array(4) : Uint8Array.of(Math.round(background.r * 255), Math.round(background.g * 255), Math.round(background.b * 255), 255);
  expect(bitmap.data).toEqual(Uint8Array.from({length: 129 * 129 * 4}, (_, i) => pixel[i % 4]!));
 }
});
