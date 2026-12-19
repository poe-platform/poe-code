import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import {tryPdfDecode,tryPdfMetadata,decodeImage,readImageMetadata,encodeImage,decodeImageToStorage,readImageMetadataFromSource,encodeStoredImage,isStoredOutputFormat,transformStoredImage,UnsupportedStoredResource,parseColor,type ImageMetadata,type ImageByteSource,type ImageByteStorage,type RgbaImage,type StoredRgbaImage,type StoredImageOperation} from "@poe-code/image-ast/portable";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn,runInternalYieldCheckpoint} from "safe-bash-contracts/yield";
import {writePropertiesStream} from "./properties.js";
import {bufferedImageBackend,canvasSample,ImageStorageFailure,performImage,runImageSteps,type ImageOperation,type SipsImageBackend} from "./image-backend.js";

export type SipsPayload=Uint8Array|ImageByteSource;
export type SipsImage=RgbaImage|StoredRgbaImage;

/** Encoded snapshots are separate from pixel scratch so encoder allocations cannot interleave. */
export class StoredSipsImages {
 readonly backend:SipsImageBackend<SipsPayload,SipsImage>;
 private readonly releases:(()=>void)[]=[];
 private workspaceBytes=0;
 private readonly pixelStorage:ImageByteStorage;
 private readonly payloadStorage:ImageByteStorage;
 constructor(readonly pixels:PagedStorage,readonly payloads:PagedStorage,readonly signal:AbortSignal,fs:FuseFileSystem,directory:string){
  const protect=(storage:PagedStorage):ImageByteStorage=>({
   allocate(length){runInternalYieldCheckpoint(signal);try{return storage.allocate(length);}catch(error){if(error instanceof ImageStorageFailure)throw error;throw new ImageStorageFailure(error);}},
   async read(position,length){runInternalYieldCheckpoint(signal);try{return await storage.read(position,length);}catch(error){if(error instanceof ImageStorageFailure)throw error;throw new ImageStorageFailure(error);}},
   async write(position,bytes){runInternalYieldCheckpoint(signal);try{await storage.write(position,bytes);}catch(error){if(error instanceof ImageStorageFailure)throw error;throw new ImageStorageFailure(error);}}
  });
  this.pixelStorage=protect(pixels);this.payloadStorage=protect(payloads);
  const transform=(image:SipsImage,node:StoredImageOperation,buffered:(image:RgbaImage)=>ImageOperation<RgbaImage>):ImageOperation<SipsImage>=>{
   // The separable resize can retain an intermediate with one old and one new axis.
   const width="width" in node&&typeof node.width==="number"?Math.max(image.width,node.width):image.width;
   const height="height" in node&&typeof node.height==="number"?Math.max(image.height,node.height):image.height;
   const pixels=node.kind==="rotate"?(image.width+image.height)**2:node.kind==="extend"?(image.width+node.left+node.right)*(image.height+node.top+node.bottom):width*height;
   this.workspace(64*pixels);
   if("data" in image){this.retainMemory(16*pixels);return buffered(image);}
   return transformStoredImage(image,this.pixelStorage,node,signal);
  };
  this.backend={
   decode:async bytes=>{
    let metadata:ImageMetadata|undefined;
    if(this.pixels.memoryBudget){
     metadata=await runImageSteps(performImage(this.backend.metadata(bytes)),signal);
     this.workspace(64*metadata.width*metadata.height+16*(bytes instanceof Uint8Array?bytes.length:bytes.size));
    }
    if(bytes instanceof Uint8Array){if(metadata)this.retainMemory(16*metadata.width*metadata.height);return decodeImage(bytes);}
    try{return await decodeImageToStorage(bytes,this.pixelStorage,signal);}catch(error){if(!(error instanceof UnsupportedStoredResource))throw error;const pdf=await tryPdfDecode(bytes,this.pixelStorage,fs,directory,signal).catch(error=>{if(error instanceof UnsupportedStoredResource)return undefined;throw error;});if(pdf)return pdf;
     const materialized=await this.materialize(bytes),metadata=readImageMetadata(materialized);
     this.retainMemory(16*metadata.width*metadata.height);return decodeImage(materialized);}
   },
   metadata:async bytes=>{
    this.workspace(16*(bytes instanceof Uint8Array?bytes.length:bytes.size));
    if(bytes instanceof Uint8Array)return readImageMetadata(bytes);
    try{const {storedDelay:ignoredDelay,...metadata}=await readImageMetadataFromSource(bytes,signal,undefined,this.pixelStorage);return metadata;}catch(error){if(!(error instanceof UnsupportedStoredResource))throw error;const pdf=await tryPdfMetadata(bytes,fs,directory,signal,{}).catch(error=>{if(error instanceof UnsupportedStoredResource)return undefined;throw error;});return pdf??readImageMetadata(await this.materialize(bytes));}
   },
   encode:async(image,options)=>{
    this.workspace(64*image.width*image.height);
    if("data" in image||!isStoredOutputFormat(options.format??image.format)){
     this.retainMemory(64*image.width*image.height);
     return encodeImage("data" in image?image:await this.materializeImage(image),options).data;
    }
    return this.retain(encodeStoredImage(image,this.pixelStorage,signal,options));
   },
   writeProperties:(bytes,format,properties,metadata)=>{
    let propertyBytes=0;for(const [key,value]of properties)propertyBytes+=2*(key.length+(value?.length??0));
    this.workspace(16*(bytes instanceof Uint8Array?bytes.length:bytes.size)+16*propertyBytes);
    if(bytes instanceof Uint8Array){if(properties.size)this.retainMemory(bytes.length+16*propertyBytes);return bufferedImageBackend.writeProperties(bytes,format,properties,metadata);}
    return properties.size?this.retain(writePropertiesStream(bytes,format,properties,metadata,signal)):bytes;
   },
   rotate:(image,degrees,background)=>transform(image,{kind:"rotate",angle:degrees,background},image=>bufferedImageBackend.rotate(image,degrees,background)),
   flip:image=>transform(image,{kind:"flip"},image=>bufferedImageBackend.flip(image)),
   flop:image=>transform(image,{kind:"flop"},image=>bufferedImageBackend.flop(image)),
   resize:(image,options)=>transform(image,{kind:"resize",...options},image=>bufferedImageBackend.resize(image,options)),
   extract:(image,options)=>transform(image,{kind:"extract",...options},image=>bufferedImageBackend.extract(image,options)),
   extend:(image,options)=>transform(image,{kind:"extend",...options},image=>bufferedImageBackend.extend(image,options)),
   oddCanvas:(image,width,height,destinationWidth,destinationHeight,background)=>{
    this.workspace(64*(image.width*image.height+destinationWidth*destinationHeight));
    if("data" in image){this.retainMemory(16*destinationWidth*destinationHeight);return bufferedImageBackend.oddCanvas(image,width,height,destinationWidth,destinationHeight,background);}
    return this.oddCanvas(image,width,height,destinationWidth,destinationHeight,background);
   }
  };
 }

 // One shared high-water allowance covers overlapping source copies, codec windows,
 // pixel caches and numeric/filter scratch. The 1 MiB floor covers bounded codec
 // windows; dimension-based allowances cover two four-channel float64 rasters
 // (64 bytes/pixel), and buffered RGBA8 + RGBA16 results use 16 bytes/pixel.
 // PagedStorage admits its own pages independently.
 // Buffered compatibility results stay live across backend calls and are charged
 // separately until the invocation drops all image and payload references.
 private workspace(bytes:number):void{
  if(!this.pixels.memoryBudget)return;
  const required=1024*1024+bytes;
  if(!Number.isSafeInteger(required)||required<0)throw new RangeError("Invalid Sips working storage size");
  if(required>this.workspaceBytes){this.retainMemory(required-this.workspaceBytes);this.workspaceBytes=required;}
 }
 private retainMemory(bytes:number):void{
  const release=this.pixels.memoryBudget?.reserve(bytes);if(release)this.releases.push(release);
 }
 close():void{for(const release of this.releases)release();this.releases.length=0;}

 async *chunks(source:ImageByteSource):AsyncGenerator<Uint8Array>{
  this.workspace(0);
  for(let position=0;position<source.size;position+=16384){this.signal.throwIfAborted();const length=Math.min(16384,source.size-position),bytes=await source.read(position,length,{signal:this.signal});this.signal.throwIfAborted();if(bytes.length!==length)throw new Error("Truncated Sips image snapshot");yield new Uint8Array(bytes);}
 }

 async retain(chunks:AsyncIterable<Uint8Array>):Promise<ImageByteSource>{
  const start=this.payloadStorage.allocate(0);let size=0;
  for await(const bytes of chunks){this.signal.throwIfAborted();for(let offset=0;offset<bytes.length;offset+=16384){const chunk=bytes.subarray(offset,offset+16384),position=this.payloadStorage.allocate(chunk.length);if(position!==start+size)throw new Error("Interleaved Sips snapshot allocation");await this.payloadStorage.write(position,chunk);size+=chunk.length;}}
  return this.source(start,size);
 }

 source(start:number,size:number):ImageByteSource{
  return {size,read:async(position,length)=>{
   this.signal.throwIfAborted();if(!Number.isSafeInteger(position)||!Number.isSafeInteger(length)||position<0||length<0||position+length>size)throw new RangeError("Invalid Sips snapshot range");
   this.workspace(2*length);
   const bytes=new Uint8Array(length);for(let offset=0;offset<length;offset+=16384)bytes.set(await this.payloadStorage.read(start+position+offset,Math.min(16384,length-offset)),offset);this.signal.throwIfAborted();return bytes;
  }};
 }

 // Explicit compatibility paths for formats whose retained codecs are still pending.
 async materialize(source:ImageByteSource):Promise<Uint8Array>{
  this.retainMemory(source.size);
  const bytes=new Uint8Array(source.size);let offset=0;for await(const chunk of this.chunks(source)){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
 }

 private async materializeImage(image:StoredRgbaImage):Promise<RgbaImage>{
  this.retainMemory(image.width*image.height*4+(image.storedData16?.length??0)*2+(image.storedDelay?.length??0)*8);
  const {position,storedData16,storedDelay,...metadata}=image,data=new Uint8Array(image.width*image.height*4);
  for(let offset=0;offset<data.length;offset+=16384)data.set(await this.pixelStorage.read(position+offset,Math.min(16384,data.length-offset)),offset);
  let data16:Uint16Array|undefined;if(storedData16){data16=new Uint16Array(storedData16.length);const bytes=new Uint8Array(data16.buffer);for(let offset=0;offset<bytes.length;offset+=16384)bytes.set(await this.pixelStorage.read(storedData16.position+offset,Math.min(16384,bytes.length-offset)),offset);}
  let delay:number[]|undefined;if(storedDelay){delay=[];for(let index=0;index<storedDelay.length;index++)delay.push((await storedDelay.at(index,{signal:this.signal}))!);}
  return {...metadata,data,...(data16?{data16}:{}),...(delay?{delay}:{})};
 }

 private async oddCanvas(image:StoredRgbaImage,width:number,height:number,destinationWidth:number,destinationHeight:number,background:Parameters<typeof bufferedImageBackend.oddCanvas>[5]):Promise<StoredRgbaImage>{
  // Stored pixels are RGBA, including decoded CMYK and CMYK-alpha sources.
  const high=image.storedData16,depth=high?"ushort":"uchar",bytesPerSample=high?2:1;
  const channels=image.channels===1?1:high&&image.channels===2?2:image.hasAlpha?4:3,pad=parseColor(background,channels===4?0:255);
  const bg=[pad.r,pad.g,pad.b,pad.a].map(value=>value*(high?257:1));
  const pages=new Map<number,Uint8Array|Uint16Array>(),pixelCount=image.width*image.height;
  const sample=async(x:number,y:number):Promise<readonly number[]|Uint8Array|Uint16Array>=>{
   if(x<0||y<0||x>=width||y>=height)return bg;
   const index=y*width+x;if(index>=pixelCount)return [NaN,NaN,NaN,NaN];
   const offset=index*4*bytesPerSample,page=Math.floor(offset/4096);let samples=pages.get(page);
   if(!samples){
    const bytes=await this.pixelStorage.read((high?.position??image.position)+page*4096,Math.min(4096,pixelCount*4*bytesPerSample-page*4096));
    samples=high?new Uint16Array(new Uint8Array(bytes).buffer):bytes;
    if(pages.size===8)pages.delete(pages.keys().next().value!);pages.set(page,samples);
   }
   const local=offset%4096/bytesPerSample;return samples.subarray(local,local+4);
  };
  const size=destinationWidth*destinationHeight*channels*bytesPerSample,start=this.payloadStorage.allocate(size);
  const buffer=high?new Uint16Array(2048):new Uint8Array(4096),bytes=new Uint8Array(buffer.buffer);let used=0,written=0,work=63;
  const offsetX=(destinationWidth-width)/2,offsetY=(destinationHeight-height)/2;
  for(let y=0;y<destinationHeight;y++)for(let x=0;x<destinationWidth;x++){
   this.signal.throwIfAborted();if(++work%4096===0)await yieldTurn(this.signal);
   const sx=x-offsetX,sy=y-offsetY,ix=Math.floor(sx),iy=Math.floor(sy),wx1=sx-ix,wy1=sy-iy,wx0=1-wx1,wy0=1-wy1;
   const a=await sample(ix,iy),b=await sample(ix+1,iy),c=await sample(ix,iy+1),d=await sample(ix+1,iy+1);
   for(let channel=0;channel<channels;channel++){
    const sourceChannel=channels===2&&channel===1?3:channel;
    buffer[used++]=canvasSample(a[sourceChannel]!,b[sourceChannel]!,c[sourceChannel]!,d[sourceChannel]!,wx0,wx1,wy0,wy1);
    if(used===buffer.length){await this.payloadStorage.write(start+written,bytes);written+=bytes.length;used=0;}
   }
  }
  if(used)await this.payloadStorage.write(start+written,bytes.subarray(0,used*bytesPerSample));
  return {...await decodeImageToStorage(this.source(start,size),this.pixelStorage,this.signal,{raw:{width:destinationWidth,height:destinationHeight,channels,depth}}),depth};
 }
}
