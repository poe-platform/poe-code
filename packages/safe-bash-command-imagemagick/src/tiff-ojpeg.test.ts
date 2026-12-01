import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "../../image-ast/src/fixtures/tiff/ojpeg-wang.json" with { type: "json" };

for(const mode of ["sync","async","command"] as const){
 it(`identifies and converts Wang OJPEG through ${mode}`,async()=>{
  const input=Buffer.from(fixture.base64,"base64"),files=new Map<string,Uint8Array>([["/in.tif",input]]),fs=new MemoryFileSystem();
  await fs.writeFile("/in.tif",input);
  const run=async(args:string[])=>{
   if(mode==="sync")return runMagickCliSync(args,files);
   if(mode==="async")return runMagickCli(args,files);
   let stdout="",stderr="";
   const result=await createMagickCommand().execute({command:"magick",args,cwd:"/",env:{},fs,signal:new AbortController().signal,stdin:(async function*(){})(),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
   return {...result,stdout,stderr};
  };
  for(const ping of [false,true])expect(await run(["identify",...(ping?["-ping"]:[]),"-format","%m|%w|%h|%z|%x|%y|%[orientation]","/in.tif"]))
   .toMatchObject({exitCode:0,stdout:"TIFF|392|575|8|300|300|TopLeft",stderr:""});
  expect(await run(["/in.tif","/out.png"])).toMatchObject({exitCode:0,stderr:""});
  const output=mode==="command"?await fs.readFile("/out.png"):files.get("/out.png")!;
  expect(createHash("sha256").update(decodeImage(output).data).digest("hex")).toBe(fixture.nativeRgbaSha256);
  if(mode==="sync"){
   for(const [args,width,height] of [[ ["-rotate","90"],575,392 ],[["-filter","point","-resize","50%"],196,288],[["-crop","120x160+100+150"],120,160]] as const){
    expect(await run(["/in.tif",...args,"/transformed.png"])).toMatchObject({exitCode:0,stderr:""});
    expect(decodeImage(files.get("/transformed.png")!)).toMatchObject({width,height});
   }
   expect(await run(["/in.tif","-compress","LZW","/lzw.tif"])).toMatchObject({exitCode:0,stderr:""});
   expect(createHash("sha256").update(decodeImage(files.get("/lzw.tif")!).data).digest("hex")).toBe(fixture.nativeRgbaSha256);
   expect(await run(["/in.tif","/out.pdf"])).toMatchObject({exitCode:0,stderr:""});
   expect(new TextDecoder().decode(files.get("/out.pdf")!.subarray(0,5))).toBe("%PDF-");
  }
  expect(input).toEqual(Buffer.from(fixture.base64,"base64"));
 });
}
