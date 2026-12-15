import type {RetainedImageMetadata,SharpInputOptions} from "../ast.js";
import type {ImageByteSource,ImageByteStorage} from "./png-storage.js";
import {checkLimitInputPixels} from "../limits.js";
import {netpbmFrameSteps,netpbmSequenceSteps, type parseNetpbmHeader} from "./netpbm-header.js";
import {SourceBytes} from "./storage-source.js";

export function netpbmMetadata({format,width,height,maxval,channels,hasAlpha,cmyk,properties}:ReturnType<typeof parseNetpbmHeader>,size:number,pages:number):RetainedImageMetadata {
 return {...(properties?{properties}:{}),format,width,height,space:cmyk?"cmyk":channels>=3?"srgb":"b-w",channels,depth:format==="pbm"?"bit":maxval>255?"ushort":"uchar",bitsPerSample:Math.ceil(Math.log2(maxval+1)),density:72,hasAlpha,size,...(pages>1?{pages}:{})};
}

/** Only frame offsets are retained. The caller owns the source and index storage lifetime. */
export async function createNetpbmMetadataReader(source:ImageByteSource,storage:ImageByteStorage,signal:AbortSignal) {
 const reader=new SourceBytes(source,signal,"Netpbm"),count=netpbmSequenceSteps(source.size);
 let counted=count.next();
 while(!counted.done)counted=count.next(await reader.at(counted.value));
 const {header,pages}=counted.value,position=storage.allocate(pages*8);
 if(!Number.isSafeInteger(position)||position<0||!Number.isSafeInteger(position+pages*8))throw new RangeError("Invalid Netpbm index storage");
 const bytes=new Uint8Array(4096),view=new DataView(bytes.buffer),io={signal};
 let used=0,written=0,frames=0;
 const flush=async()=>{signal.throwIfAborted();await storage.write(position+written,bytes.subarray(0,used),io);signal.throwIfAborted();written+=used;used=0;};
 const steps=netpbmFrameSteps(source.size);
 let next=steps.next();
 while(!next.done) {
  if(typeof next.value==="number")next=steps.next(await reader.at(next.value));
  else {
   if(frames++>=pages)throw new Error("Netpbm frame sequence changed");
   view.setFloat64(used,next.value.offset,true);used+=8;
   if(used===bytes.length)await flush();
   next=steps.next();
  }
 }
 if(frames!==pages)throw new Error("Netpbm frame sequence changed");
 if(used)await flush();
 return {format:header.format,async read(options?:SharpInputOptions):Promise<RetainedImageMetadata> {
  signal.throwIfAborted();
  const page=options?.page??0;
  if(!Number.isSafeInteger(page)||page<0||page>=pages)throw new RangeError("Netpbm page out of range");
  const entry=await storage.read(position+page*8,8,io);signal.throwIfAborted();
  if(!(entry instanceof Uint8Array)||entry.length!==8)throw new Error("Truncated Netpbm index storage");
  const offset=new DataView(entry.buffer,entry.byteOffset,entry.byteLength).getFloat64(0,true);
  if(!Number.isSafeInteger(offset)||offset<0||offset>=source.size)throw new RangeError("Invalid Netpbm frame offset");
  const frame=netpbmSequenceSteps(source.size-offset,0);
  let selected=frame.next();
  while(!selected.done)selected=frame.next(await reader.at(offset+selected.value));
  const metadata=netpbmMetadata(selected.value.header,source.size,options?.page===undefined?pages:page+1);
  checkLimitInputPixels(metadata.width,metadata.height,options);
  return metadata;
 }};
}
