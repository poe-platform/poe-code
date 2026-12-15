import type {RetainedImageMetadata,SharpInputOptions} from "../ast.js";
import type {ImageByteSource,ImageByteStorage} from "./png-storage.js";
import {SourceBytes} from "./storage-source.js";
import {tiffDirectorySteps,tiffPageSteps} from "./tiff-pages.js";
import {readTiffHeaderFromSource} from "./tiff-input-storage.js";

export async function readTiffMetadataFromSource(source:ImageByteSource,signal:AbortSignal,options?:SharpInputOptions,directory?:{reader:SourceBytes;offset:number;pages:number;le:boolean;big:boolean}):Promise<RetainedImageMetadata> {
  const {metadata:decoded,colorMap,palette}=await readTiffHeaderFromSource(source,signal,options,directory);
  let paletteDepth=1;
  if(palette)for(let index=0;index<colorMap.count;index++){
   const value=(await colorMap.at(index))!;
   while(paletteDepth<16&&value*(2**paletteDepth-1)%65535!==0)paletteDepth++;
   if(paletteDepth===16)break;
  }
  return {...(decoded.exif===undefined?{}:{exif:decoded.exif}),...(decoded.icc===undefined?{}:{icc:decoded.icc}),...(decoded.iptc===undefined?{}:{iptc:decoded.iptc}),...(decoded.xmp===undefined?{}:{xmp:decoded.xmp}),...(decoded.pages===undefined?{}:{pages:decoded.pages}),...(decoded.properties?{properties:decoded.properties}:{}),format:"tiff",tiffCompression:decoded.tiffCompression,...(palette?{tiffPaletteDepth:paletteDepth}:{}),width:decoded.width,height:decoded.height,space:decoded.space,channels:decoded.channels,depth:decoded.depth,
   ...(decoded.magickColorspace?{magickColorspace:decoded.magickColorspace}:{}),...(decoded.bitsPerSample===undefined?{}:{bitsPerSample:decoded.bitsPerSample}),density:decoded.density,...(decoded.resolution?{resolution:decoded.resolution}:{}),hasAlpha:decoded.hasAlpha,
   ...(decoded.orientation===undefined?{}:{orientation:decoded.orientation}),size:source.size};
}

/** Caller-owned source and scratch storage must outlive this reader. Only offsets are retained. */
export async function createTiffMetadataReader(source:ImageByteSource,storage:ImageByteStorage,signal:AbortSignal) {
 const reader=new SourceBytes(source,signal,"TIFF"),count=tiffPageSteps(source.size);
 const le=await reader.at(0)===73,big=await reader.at(le?2:3)===43;
 let counted=count.next();
 while(!counted.done)counted=count.next(await reader.at(counted.value));
 const {pages}=counted.value,position=storage.allocate(pages*8);
 if(!Number.isSafeInteger(position)||position<0||!Number.isSafeInteger(position+pages*8))throw new RangeError("Invalid TIFF directory storage");
 const bytes=new Uint8Array(4096),view=new DataView(bytes.buffer),io={signal};
 let used=0,written=0;
 const flush=async()=>{signal.throwIfAborted();await storage.write(position+written,bytes.subarray(0,used),io);signal.throwIfAborted();written+=used;used=0;};
 const steps=tiffDirectorySteps(source.size);
 let next=steps.next();
 while(!next.done) {
  if(typeof next.value==="number")next=steps.next(await reader.at(next.value));
  else {
   if(next.value.page>=pages)throw new Error("TIFF directory chain changed");
   view.setFloat64(used,next.value.offset,true);used+=8;
   if(used===bytes.length)await flush();
   next=steps.next();
  }
 }
 if(next.value!==pages)throw new Error("TIFF directory chain changed");
 if(used)await flush();
 return async(options?:SharpInputOptions):Promise<RetainedImageMetadata>=>{
  signal.throwIfAborted();
  const page=options?.page??0;
  if(!Number.isSafeInteger(page)||page<0)throw new RangeError("Invalid TIFF page");
  if(page>=pages)throw new RangeError("TIFF page out of range");
  const entry=await storage.read(position+page*8,8,io);signal.throwIfAborted();
  if(!(entry instanceof Uint8Array)||entry.length!==8)throw new Error("Truncated TIFF directory storage");
  const offset=new DataView(entry.buffer,entry.byteOffset,entry.byteLength).getFloat64(0,true);
  return readTiffMetadataFromSource(source,signal,options,{reader,offset,pages,le,big});
 };
}
