import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
const fixture: { base64: string; nativeRgbaSha256: string } = JSON.parse(readFileSync(new URL("../../image-ast/src/fixtures/tiff/ojpeg-wang.json", import.meta.url), "utf8"));

const hp: { base64: string; nativeRgbaSha256: string } = JSON.parse(readFileSync(new URL("../../image-ast/src/fixtures/tiff/ojpeg-hp.json", import.meta.url), "utf8"));

const tile: { base64: string; nativeRgbaSha256: string; nativeTransforms: string[] } = JSON.parse(readFileSync(new URL("../../image-ast/src/fixtures/tiff/ojpeg-tile.json", import.meta.url), "utf8"));

for(const [sample,width,height,density] of [[fixture,392,575,300],[hp,160,160,100],[tile,234,213,75]] as const)
for(const mode of ["sync","async","command"] as const){
 it(`identifies and converts ${width}x${height} OJPEG through ${mode}`,async()=>{
  const input=Buffer.from(sample.base64,"base64"),files=new Map<string,Uint8Array>([["/in.tif",input]]),fs=createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.tif", input);
  const run=async(args:string[])=>{
   if(mode==="sync")return runMagickCliSync(args,files);
   if(mode==="async")return runMagickCli(args,files);
   let stdout="",stderr="";
   const result=await createMagickCommand().execute({command:"magick",args,cwd:"/",env:{},fs:fs,signal:new AbortController().signal,stdin:(async function*(){})(),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
   return {...result,stdout,stderr};
  };
  for(const ping of [false,true])expect(await run(["identify",...(ping?["-ping"]:[]),"-format","%m|%w|%h|%z|%x|%y|%[orientation]","/in.tif"]))
   .toMatchObject({exitCode:0,stdout:`TIFF|${width}|${height}|8|${density}|${density}|TopLeft`,stderr:""});
  expect(await run(["/in.tif","/out.png"])).toMatchObject({exitCode:0,stderr:""});
  const output=mode==="command"?await readFuseFile(fs, "/out.png"):files.get("/out.png")!;
  expect(createHash("sha256").update(decodeImage(output).data).digest("hex")).toBe(sample.nativeRgbaSha256);
  if(mode==="sync"||sample===tile){
   let transformIndex=0;
   for(const [args,outWidth,outHeight] of [[ ["-rotate","90"],height,width ],[["-filter","point","-resize","50%"],Math.round(width/2),Math.round(height/2)],[["-crop","80x80+40+40"],80,80]] as const){
    expect(await run(["/in.tif",...args,"/transformed.png"])).toMatchObject({exitCode:0,stderr:""});
    const transformed=decodeImage(mode==="command"?await readFuseFile(fs, "/transformed.png"):files.get("/transformed.png")!);
    expect(transformed).toMatchObject({width:outWidth,height:outHeight});
    if(sample===tile)expect(createHash("sha256").update(transformed.data).digest("hex")).toBe(tile.nativeTransforms[transformIndex]);
    transformIndex++;
   }
   expect(await run(["/in.tif","-compress","LZW","/lzw.tif"])).toMatchObject({exitCode:0,stderr:""});
   expect(createHash("sha256").update(decodeImage(mode==="command"?await readFuseFile(fs, "/lzw.tif"):files.get("/lzw.tif")!).data).digest("hex")).toBe(sample.nativeRgbaSha256);
   expect(await run(["/in.tif","/out.pdf"])).toMatchObject({exitCode:0,stderr:""});
   const pdf=mode==="command"?await readFuseFile(fs, "/out.pdf"):files.get("/out.pdf")!;
   expect(new TextDecoder().decode(pdf.subarray(0,5))).toBe("%PDF-");
  }
  expect(input).toEqual(Buffer.from(sample.base64,"base64"));
 });
}
