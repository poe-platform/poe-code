import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

for (const [name, width, blue, filled, triangle, dash = []] of [
  ["shadow-none",0,false,true,false],
  ["shape-outline-blue2",2.01256,true,true,false],
  ["shape-outline-black1",0.99211,false,true,false],
  ["shape-outline-unfilled-blue2",2.01256,true,false,false],
  ["shape-outline-triangle-blue2",2.01256,true,true,true],
  ["outline-next-dash",2.01256,true,true,false,[4,3]],
  ["outline-next-dot",2.01256,true,true,false,[1,3]],
  ["outline-next-dashDot",2.01256,true,true,false,[4,3,1,3]],
  ["outline-next-lgDash",2.01256,true,true,false,[8,3]],
  ["outline-gap-unfilled-dash",2.01256,true,false,false,[4,3]],
  ["outline-gap-dash-wide6",6.00935,true,true,false,[4,3]]
] as const) it(`preserves authored shape paint: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-${name}.pptx`,import.meta.url)));
  const fs=createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs,"/input.pptx",input);
    let stderr="";
    const result=await createSofficeCommand().execute({command:"soffice",cwd:"/",env:{},fs,signal:new AbortController().signal,
      ...createCommandArguments(["--headless","--convert-to","pdf","/input.pptx"]),stdin:toByteSource(""),stdout:{async write(){}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode,0,stderr);
    assert.deepEqual(await readFuseFile(fs,"/input.pptx"),input);
    const paths=PdfDocument.load(await readFuseFile(fs,"/input.pdf")).getPage(0).evaluateDisplayList().paths;
    const outlines=paths.filter(path=>path.strokeColor);
    assert.equal(outlines.length,width?1:0);
    if(width){
      const outline=outlines[0]!;
      assert.equal((outline.dashArray ?? []).length,dash.length);
      for (const [i,length] of dash.entries()) {
        assert.ok(Math.abs(outline.dashArray![i]!-length*outline.strokeWidth!)<0.001,"scales dashes by the retained stroke width");
        assert.ok(Math.abs(outline.dashArray![i]!-length*width)<length*0.02,"matches recorded WASM dash length within line-width unit rounding");
      }
      assert.deepEqual(outline.strokeColor,{r:0,g:0,b:blue?1:0});
      assert.ok(Math.abs(outline.strokeWidth!-width)<0.02,"matches recorded WASM line width within unit rounding");
      assert.deepEqual(outline.segments,triangle ? [
        {kind:"move",x:72,y:396},{kind:"line",x:144,y:468},{kind:"line",x:216,y:396},{kind:"close"}
      ] : [{kind:"rect",x:72,y:396,width:144,height:72}]);
    }
    const fills=paths.filter(path=>path.fillColor?.r===1&&path.fillColor.g===0&&path.fillColor.b===0);
    assert.equal(fills.length,filled?1:0,"red foreground remains exact");
  } finally {await fs.destroy();}
});

// Width-relative arrays recorded from LibreOffice WASM 24.8.8.
for (const [pattern, lengths] of [
  ["solid", []], ["lgDash", [8, 3]],
  ["lgDashDot", [8, 3, 1, 3]], ["lgDashDotDot", [8, 3, 1, 3, 1, 3]]
] as const) for (const width of [2, 6]) for (const filled of [false, true]) {
  it(`preserves ${pattern} vector outlines at ${width}pt with fill ${filled}`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const input = createStoredZipArchive({
      "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
      "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr>
        <a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/>
        ${filled ? '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>' : '<a:noFill/>'}
        <a:ln w="${width * 12700}"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill><a:prstDash val="${pattern}"/></a:ln>
        </p:spPr></p:sp></p:spTree></p:cSld></p:sld>`)
    });
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.pptx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.pptx"]),
        stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
      const paths = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().paths;
      const outlines = paths.filter(path => path.strokeColor);
      assert.equal(outlines.length, 1, "retains the outline as a vector path");
      const outline = outlines[0]!;
      assert.deepEqual(outline.strokeColor, {r: 0, g: 0, b: 1});
      assert.equal(outline.strokeWidth, width);
      assert.deepEqual(outline.dashArray ?? [], lengths.map(length => length * width));
      assert.deepEqual(outline.segments, [{kind: "rect", x: 72, y: 396, width: 144, height: 72}]);
      const fills = paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 0 && path.fillColor.b === 0);
      assert.equal(fills.length, filled ? 1 : 0, "preserves authored fill");
      if (filled) assert.deepEqual(fills[0]!.segments, outline.segments);
    } finally { await fs.destroy(); }
  });
}

for (const alpha of [100000, 50000]) for (const pattern of ["solid","dash"]) for (const geometry of ["rect","triangle","ellipse","roundRect","diamond"]) it(`keeps ${pattern} ${geometry} outline alpha ${alpha} and fill on the same rotated group contour`, async () => {
  const encode=(text:string)=>new TextEncoder().encode(text);
  const input=createStoredZipArchive({
    "ppt/presentation.xml":encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml":encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:grpSp><p:grpSpPr><a:xfrm rot="5400000"><a:off x="1270000" y="1270000"/><a:ext cx="5080000" cy="2540000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="1270000"/></a:xfrm></p:grpSpPr>
      <p:sp><p:spPr><a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm><a:prstGeom prst="${geometry}"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:ln w="25400"><a:solidFill><a:srgbClr val="0000FF"><a:alpha val="${alpha}"/></a:srgbClr></a:solidFill><a:prstDash val="${pattern}"/></a:ln></p:spPr></p:sp>
      </p:grpSp></p:spTree></p:cSld></p:sld>`)
  });
  const fs=createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs,"/input.pptx",input);
    await runSofficeFileCli(["--convert-to","pdf","/input.pptx"],{filesystem:fs,signal:new AbortController().signal,stdout:{async write(){}},stderr:{async write(){}}});
    const paths=PdfDocument.load(await readFuseFile(fs,"/input.pdf")).getPage(0).evaluateDisplayList().paths;
    const outline=paths.find(path=>path.strokeColor?.b===1)!;
    assert.ok(outline);
    const fill=paths.find(path=>path.fillColor?.r===1)!;
    assert.deepEqual(fill.fillColor,{r:1,g:0,b:0});
    assert.deepEqual(fill.segments,outline.segments);
    if(alpha<100000){
      assert.notEqual(fill,outline,"translucent outline composites over the previously painted fill");
      assert.equal(fill.strokeColor,undefined);
      assert.equal(outline.fillColor,undefined);
      assert.ok(paths.indexOf(fill)<paths.indexOf(outline));
    }
    assert.deepEqual(outline.dashArray ?? [],pattern === "dash" ? [8,6] : []);
    assert.equal(fill.fillAlpha,1);
    assert.equal(outline.strokeAlpha,alpha/100000);
    assert.equal(outline.strokeWidth,2,"group scale does not inflate authored line width");
    assert.equal(outline.segments.at(-1)?.kind,"close");
    if(geometry==="rect") assert.deepEqual(outline.segments,[
      {kind:"move",x:450,y:490},{kind:"line",x:250,y:490},{kind:"line",x:250,y:390},{kind:"line",x:450,y:390},{kind:"close"}
    ]);
    if(geometry==="triangle") assert.deepEqual(outline.segments,[
      {kind:"move",x:450,y:490},{kind:"line",x:350,y:390},{kind:"line",x:250,y:490},{kind:"close"}
    ]);
  } finally {await fs.destroy();}
});

for (const mode of ["budget","cancel"] as const) it(`keeps outlined conversion atomic on ${mode}`, async () => {
  const backing=createMemoryFuseFileSystem(),controller=new AbortController();
  const input=new Uint8Array(readFileSync(new URL("./fixtures/pptx-outline-gap-unfilled-dash.pptx",import.meta.url))),previous=new TextEncoder().encode("previous PDF");
  const fs={...backing,async publish(...args:Parameters<NonNullable<typeof backing.publish>>) {
    if(mode==="cancel")controller.abort(new Error("cancel outlined slide"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs,"/input.pptx",input);await writeFuseFile(fs,"/input.pdf",previous);
    await assert.rejects(runSofficeFileCli(["--convert-to","pdf","/input.pptx"],{filesystem:fs,signal:controller.signal,limits:mode==="budget"?{maxOutputBytes:8}:{},stdout:{async write(){}},stderr:{async write(){}}}));
    assert.deepEqual(await readFuseFile(fs,"/input.pdf"),previous);
    assert.deepEqual(await readFuseFile(fs,"/input.pptx"),input);
  } finally {await backing.destroy();}
});
