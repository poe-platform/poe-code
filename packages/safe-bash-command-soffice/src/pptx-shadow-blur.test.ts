import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli, createStoredZipArchive } from "./index.js";

for (const [radius, referenceCount] of [[2,4977],[6,11358]] as const) it(`renders the ${radius}pt shadow with fading edges and retained foreground`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-shadow-blur${radius}.pptx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command:"soffice",cwd:"/",env:{},fs,signal:new AbortController().signal,
      ...createCommandArguments(["--convert-to","pdf","/input.pptx"]),stdin:toByteSource(""),stdout:{async write(){}},stderr:{async write(bytes){stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode,0,stderr);
    assert.deepEqual(await readFuseFile(fs,"/input.pptx"),input);
    const page = PdfDocument.load(await readFuseFile(fs,"/input.pdf")).getPage(0);
    // Actual WASM soft-mask samples, before PDF-reader resampling, at the top
    // edge through the object center. Catch profile differences hidden by pdf-ast.
    const shadow = page.evaluateDisplayList().images[0]!;
    const referenceMask = radius === 2
      ? [2,6,15,26,39,57,78,103,130,157,181,202,219,233,243,251,255]
      : [0,2,3,4,6,8,10,13,17,21,24,29,34,40,45,51,58,65,72,79,87,96,104,113,123,132,142,151,160,169,177,184,191,198,204,211,216,222,227,231,235,239,243,246,249,251,253,254,255];
    for (const [row, alpha] of referenceMask.entries()) {
      const actual = shadow.decodedRgba![(row * shadow.width + Math.floor(shadow.width / 2)) * 4 + 3]!;
      assert.ok(Math.abs(actual - alpha) <= 5, `mask row ${row}: ${actual} vs WASM ${alpha}`);
    }
    const raster = decodePngImage(page.renderToPng({scale:2}));
    const sample = (x:number,y:number) => [...raster.data.slice((y*raster.width+x)*4,(y*raster.width+x)*4+3)];
    let gray=0,minX=Infinity,minY=Infinity,maxX=0,maxY=0;
    const shades = new Set<number>();
    for(let y=0;y<raster.height;y++)for(let x=0;x<raster.width;x++){
      const at=(y*raster.width+x)*4,r=raster.data[at]!,g=raster.data[at+1]!,b=raster.data[at+2]!;
      if(r===g&&g===b&&r<255){gray++;shades.add(r);minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}
    }
    // Supplied LibreOffice WASM PDFs rendered by pdf-ast at 144 DPI.
    // The original report used a different rasterizer (4219 / 9185 pixels).
    assert.ok(Math.abs(gray-referenceCount)/referenceCount<0.05,`${gray} outside gray pixels vs ${referenceCount}`);
    assert.ok(shades.size>10,"soft fading edges");
    const referenceEdge = radius === 2 ? [255,255,255,255,248,197,99,26,6,6,6,6,6,6,6] : [254,248,238,223,203,179,149,122,100,83,72,64,64,64,64];
    for (const [i, value] of referenceEdge.entries())
      assert.ok(Math.abs(sample(440,(66+i)*2)[0]!-value)<=8, `edge at ${66+i}pt matches WASM`);
    assert.ok(Math.abs(maxX/2-(222+radius))<1.5);
    assert.ok(Math.abs(minY/2-(72-radius))<1.5);
    assert.ok(Math.abs(maxY/2-(144+radius))<1.5);
    assert.ok(minX>=2*(78-radius)-2);
    assert.deepEqual(sample(200,200),[255,0,0]);
    assert.deepEqual(sample(460,200),[255,255,255]);
    assert.deepEqual(page.evaluateDisplayList().paths.at(-1)!.segments,[{kind:"rect",x:72,y:396,width:144,height:72}]);
  } finally { await fs.destroy(); }
});

for (const mode of ["budget","cancel"] as const) it(`keeps blurred shadow conversion atomic on ${mode}`, async () => {
  const backing=createMemoryFuseFileSystem(), controller=new AbortController();
  const input=new Uint8Array(readFileSync(new URL("./fixtures/pptx-shadow-blur6.pptx",import.meta.url))), previous=new TextEncoder().encode("previous PDF");
  const fs={...backing,async publish(...args:Parameters<NonNullable<typeof backing.publish>>) {
    if(mode==="cancel")controller.abort(new Error("cancel blurred shadow"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs,"/input.pptx",input);await writeFuseFile(fs,"/input.pdf",previous);
    await assert.rejects(runSofficeFileCli(["--convert-to","pdf","/input.pptx"],{filesystem:fs,signal:controller.signal,limits:mode==="budget"?{maxOutputBytes:8}:{},stdout:{async write(){}},stderr:{async write(){}}}));
    assert.deepEqual(await readFuseFile(fs,"/input.pdf"),previous);
    assert.deepEqual(await readFuseFile(fs,"/input.pptx"),input);
  } finally {await backing.destroy();}
});

it("caps a large object shadow independently of the slide size", async () => {
  const encode=(text:string)=>new TextEncoder().encode(text);
  const input=createStoredZipArchive({
    "ppt/presentation.xml":encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml":encode('<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="127000000" cy="127000000"/></a:xfrm><a:prstGeom prst="ellipse"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:effectLst><a:outerShdw blurRad="12700000"><a:srgbClr val="000000"/></a:outerShdw></a:effectLst></p:spPr></p:sp></p:spTree></p:cSld></p:sld>')
  });
  const fs=createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs,"/input.pptx",input);
    await runSofficeFileCli(["--convert-to","pdf","/input.pptx"],{filesystem:fs,signal:new AbortController().signal,stdout:{async write(){}},stderr:{async write(){}}});
    const images=PdfDocument.load(await readFuseFile(fs,"/input.pdf")).getPage(0).evaluateDisplayList().images;
    assert.equal(images.length,1);
    const pixels=images[0]!.decodedRgba!;
    assert.ok(pixels.length<=250000*4,"object raster stays within the pixel cap");
    assert.equal(pixels[3],0,"ellipse corner remains transparent");
    assert.ok(pixels.some((value,index)=>index%4===3&&value>0&&value<255),"large mask keeps fading edges");
  } finally {await fs.destroy();}
});

// Recorded actual WASM mask samples at normalized object-mask coordinates.
// Partial opacity lives in its PDF graphics state; ours stores it in the mask.
for (const [name, reference] of [
  ["blur2-alpha50", [13,79,128,128,128,109,128,127]],
  ["blur6-blue", [4,24,96,211,194,37,255,64]],
  ["wide150-blur2", [22,148,255,255,255,255,255,247]],
  ["blur6-ellipse", [4,25,95,210,188,32,255,64]],
  ["blur6-triangle", [2,7,44,145,0,0,0,65]],
] as const) it(`preserves the WASM shadow profile for ${name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-shadow-next-${name}.pptx`, import.meta.url)));
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem:fs, signal:new AbortController().signal, stdout:{async write(){}}, stderr:{async write(){}}});
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    const image = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().images[0]!;
    const positions = [[.5,.01],[.5,.03],[.5,.06],[.5,.1],[.95,.5],[.98,.5],[.25,.25],[.5,.95]] as const;
    for (const [i, [x,y]] of positions.entries()) {
      const at = (Math.floor(y * image.height) * image.width + Math.floor(x * image.width)) * 4;
      assert.ok(Math.abs(image.decodedRgba![at+3]! - reference[i]!) <= 6, `sample ${i} matches reference within raster rounding`);
      assert.deepEqual([...image.decodedRgba!.slice(at,at+3)], name === "blur6-blue" ? [0,0,255] : [0,0,0]);
    }
  } finally { await fs.destroy(); }
});
