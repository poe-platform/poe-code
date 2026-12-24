import {createMemoryFuseFileSystem,readFuseFile,writeFuseFile} from "@poe-code/safe-fs/core";
import {expect,it,onTestFinished} from "vitest";
import sharp from "./index.js";

// Recorded Sharp 0.34.5/libvips 8.17.3 bytes: translucent colour is cast while premultiplied,
// and hidden colour at zero alpha is cleared even for an identity blur kernel.
const input=Uint8Array.of(51,122,193,85,11,99,222,0,90,180,240,255);
const expected=Uint8Array.of(51,120,192,85,0,0,0,0,90,180,240,255);

for(const precision of ["integer","float"] as const)
for(const options of [{sigma:0.3},{sigma:0.5},{sigma:1.5,minAmplitude:1}])
it(`retains alpha conversion for an identity ${precision} blur ${JSON.stringify(options)}`,async()=>{
  const result=await sharp(input,{raw:{width:3,height:1,channels:4}}).blur({...options,precision}).raw().toBuffer();
  expect(result).toEqual(expected);
});

it("retains alpha conversion for the one-pixel blur",async()=>{
  const result=await sharp(input.subarray(0,4),{raw:{width:1,height:1,channels:4}}).blur(0.5).raw().toBuffer();
  expect(result).toEqual(expected.subarray(0,4));
});

it.each([
  {precision:"integer" as const,sigma:0.7,bytes:[52,120,191,68,81,166,229,69,90,179,239,203]},
  {precision:"float" as const,sigma:0.6,bytes:[51,120,192,70,80,164,227,56,90,180,240,212]},
  {precision:"float" as const,sigma:0.7,bytes:[51,120,192,67,80,165,228,71,90,180,240,201]}
])("preserves nonzero $precision blur at sigma=$sigma",async({precision,sigma,bytes})=>{
  const result=await sharp(input,{raw:{width:3,height:1,channels:4}}).blur({sigma,precision}).raw().toBuffer();
  expect(result).toEqual(Uint8Array.from(bytes));
});

it("leaves a disabled blur and RGB identity blur unchanged",async()=>{
  expect(await sharp(input,{raw:{width:3,height:1,channels:4}}).blur(0.5).blur(false).raw().toBuffer()).toEqual(input);
  const rgb=Uint8Array.of(51,122,193);
  expect(await sharp(rgb,{raw:{width:1,height:1,channels:3}}).blur(0.5).raw().toBuffer()).toEqual(rgb);
});

it("retains identity blur alpha conversion through file resources",async()=>{
  const filesystem=createMemoryFuseFileSystem();
  onTestFinished(()=>filesystem.destroy());
  const png=sharp(input,{raw:{width:3,height:1,channels:4}}).png().toBufferSync();
  await writeFuseFile(filesystem,"/input.png",png);
  await sharp("/input.png",{filesystem}).blur(0.5).raw().toFile("/output");
  expect(await readFuseFile(filesystem,"/output")).toEqual(expected);
});
