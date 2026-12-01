import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "../../image-ast/src/fixtures/tiff/ojpeg-wang.json" with { type: "json" };

import hp from "../../image-ast/src/fixtures/tiff/ojpeg-hp.json" with { type: "json" };

for(const [sample,width,height,density] of [[fixture,392,575,300],[hp,160,160,100]] as const)
for(const mode of ["sync","async","command"] as const){
 it(`identifies and converts ${width}x${height} OJPEG through ${mode}`,async()=>{
  const input=Buffer.from(sample.base64,"base64"),files=new Map<string,Uint8Array>([["/in.tif",input]]),fs=new MemoryFileSystem();
  await fs.writeFile("/in.tif",input);
  const run=async(args:string[])=>{
   if(mode==="sync")return runMagickCliSync(args,files);
   if(mode==="async")return runMagickCli(args,files);
   let stdout="",stderr="";
   const result=await createMagickCommand().execute({command:"magick",args,cwd:"/",env:{},fs,signal:new AbortController().signal,stdin:(async function*(){})(),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
   return {...result,stdout,stderr};
  };
  for(const ping of [false,true])expect(await run(["identify",...(ping?["-ping"]:[]),"-format","%m|%w|%h|%z|%x|%y|%[orientation]","/in.tif"]))
   .toMatchObject({exitCode:0,stdout:`TIFF|${width}|${height}|8|${density}|${density}|TopLeft`,stderr:""});
  expect(await run(["/in.tif","/out.png"])).toMatchObject({exitCode:0,stderr:""});
  const output=mode==="command"?await fs.readFile("/out.png"):files.get("/out.png")!;
  expect(createHash("sha256").update(decodeImage(output).data).digest("hex")).toBe(sample.nativeRgbaSha256);
  if(mode==="sync"){
   for(const [args,outWidth,outHeight] of [[ ["-rotate","90"],height,width ],[["-filter","point","-resize","50%"],Math.round(width/2),Math.round(height/2)],[["-crop","80x80+10+10"],80,80]] as const){
    expect(await run(["/in.tif",...args,"/transformed.png"])).toMatchObject({exitCode:0,stderr:""});
    expect(decodeImage(files.get("/transformed.png")!)).toMatchObject({width:outWidth,height:outHeight});
   }
   expect(await run(["/in.tif","-compress","LZW","/lzw.tif"])).toMatchObject({exitCode:0,stderr:""});
   expect(createHash("sha256").update(decodeImage(files.get("/lzw.tif")!).data).digest("hex")).toBe(sample.nativeRgbaSha256);
   expect(await run(["/in.tif","/out.pdf"])).toMatchObject({exitCode:0,stderr:""});
   expect(new TextDecoder().decode(files.get("/out.pdf")!.subarray(0,5))).toBe("%PDF-");
  }
  expect(input).toEqual(Buffer.from(sample.base64,"base64"));
 });
}
