import type {ImageByteStorage,StoredRgbaImage} from "../codecs/png-storage.js";
import {AffineSampler,type AffineSpec} from "./affine.js";
import {ResamplePixels,ResampleOutput} from "./storage-resample-raster.js";
export async function affineStoredImage(image:StoredRgbaImage,storage:ImageByteStorage,spec:AffineSpec,signal:AbortSignal):Promise<StoredRgbaImage> {
 signal.throwIfAborted();
 const sampler=new AffineSampler(image.width,image.height,spec,image.storedData16?65535:255);if(sampler.identity) return image;
 const hasAlpha=image.hasAlpha || spec.background.a<255,reader=new ResamplePixels(image,storage,signal);
 const output=new ResampleOutput({...image,hasAlpha,channels:hasAlpha?(image.channels<3?2:4):image.channels},sampler.width,sampler.height,storage,signal);
 for(let y=0;y<sampler.height;y++) for(let x=0;x<sampler.width;x++) {
  const count=sampler.prepare(x,y);
  for(let i=0;i<count;i++) {
   const position=sampler.positions[i]!;
   if(position<0)sampler.add(0,0,0,0,i);
   else {const pixel=await reader.sample(position);sampler.add(pixel[0]!,pixel[1]!,pixel[2]!,pixel[3]!,i);}
  }
  const pixel=sampler.pixel();await output.pixel(pixel[0]!,pixel[1]!,pixel[2]!,pixel[3]!);
 }
 return output.finish();
}
