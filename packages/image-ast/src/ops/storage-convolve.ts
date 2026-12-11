import type {ImageAstNode} from "../ast.js";
import type {ImageByteStorage,StoredRgbaImage} from "../codecs/png-storage.js";
import {Pixels,Output} from "./storage-raster.js";
import {ConvolutionPixel} from "./convolve.js";

export async function convolveStoredImage(image:StoredRgbaImage,storage:ImageByteStorage,operation:Extract<ImageAstNode,{kind:"convolve"}>,signal:AbortSignal):Promise<StoredRgbaImage> {
  signal.throwIfAborted();
  const reader=new Pixels(image,storage,signal),output=new Output(image,image.width,image.height,storage,signal);
  // Keep scratch independent of image/kernel dimensions. Visit each kernel tap
  // across a strip before advancing, so tall kernels cannot evict a source page
  // between adjacent output pixels. Each pixel still accumulates in kernel order.
  const accumulators=Array.from({length:Math.min(256,image.width)},()=>new ConvolutionPixel(image,operation.scale,operation.offset));
  const rx=Math.floor(operation.width/2),ry=Math.floor(operation.height/2);
  for(let y=0;y<image.height;y++) for(let left=0;left<image.width;left+=accumulators.length) {
    const width=Math.min(accumulators.length,image.width-left);
    for(let x=0;x<width;x++) accumulators[x]!.clear();
    for(let ky=0;ky<operation.height;ky++) for(let kx=0;kx<operation.width;kx++) {
      const sy=Math.max(0,Math.min(image.height-1,y+ky-ry)),weight=operation.kernel[ky*operation.width+kx]??0;
      for(let x=0;x<width;x++) {
        const sx=Math.max(0,Math.min(image.width-1,left+x+kx-rx)),pixel=await reader.pixel(sy*image.width+sx);
        accumulators[x]!.add(pixel&255,pixel>>>8&255,pixel>>>16&255,pixel>>>24,weight);
      }
    }
    for(let x=0;x<width;x++) {
      const pixel=accumulators[x]!.pixel((await reader.pixel(y*image.width+left+x))>>>24);
      await output.pixel(pixel&255,pixel>>>8&255,pixel>>>16&255,pixel>>>24);
    }
  }
  return output.finish();
}
