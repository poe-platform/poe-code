import { PdfPixels } from "./pdf-pixels.js";
import {createByteCodec,defaultRuntime} from "@poe-code/compression";
import type {ImageByteStorage,StoredRgbaImage} from "./png-storage.js";

/** Stream image pages with preserved image forms and necessary soft-mask objects. Pixel bytes and
 * multipage cross-reference offsets stay in caller-owned storage. */
export async function* encodePdfFromStorage(image:StoredRgbaImage,storage:ImageByteStorage,signal:AbortSignal):AsyncGenerator<Uint8Array>{
 signal.throwIfAborted();
 const pages=image.storedPdfPages?.length ?? 1;
 if(!Number.isSafeInteger(pages)||pages<=0||!Number.isSafeInteger(pages*56))throw new RangeError("Invalid PDF page count");
 const pageOffsets=pages>1?storage.allocate(pages*56):undefined;
 const encoder=new TextEncoder(),offsets:number[]=[0];let offset=0;
 const text=(value:string)=>{const bytes=encoder.encode(value);offset+=bytes.length;return bytes;};
 const object=(number:number,value:string)=>{offsets[number<3?number:3+(number-3)%7]=offset;return text(`${number} 0 obj\n${value}\nendobj\n`);};
 yield text("%PDF-1.4\n");
 yield object(1,"<< /Type /Catalog /Pages 2 0 R >>");
 offsets[2]=offset;
 yield text("2 0 obj\n<< /Type /Pages /Kids [");
 for(let index=0;index<pages;index++){
  signal.throwIfAborted();if(index%1024===0)await defaultRuntime.yieldTurn(signal);
  yield text(`${3+index*7} 0 R `);
 }
 yield text(`] /Count ${pages} >>\nendobj\n`);
 for(let index=0;index<pages;index++){
 signal.throwIfAborted();
 const page=image.storedPdfPages?await image.storedPdfPages.at(index):image;
 signal.throwIfAborted();
 const {width,height,position}=page,count=width*height;
 if(!Number.isSafeInteger(width)||width<=0||!Number.isSafeInteger(height)||height<=0||!Number.isSafeInteger(count*4)||!Number.isSafeInteger(position)||position<0||!Number.isSafeInteger(position+count*4))throw new RangeError("Invalid PDF backing dimensions");
 const source=page.storedJpegSource,pixels=new PdfPixels(page,!!source);
 const sampleBytes=page.storedData16?2:1;
 const readPixels=async(start:number,pixelCount:number)=>{
  const length=pixelCount*4*sampleBytes;
  const bytes=await storage.read((page.storedData16?.position??position)+start*4*sampleBytes,length,{signal});
  signal.throwIfAborted();if(bytes.length!==length)throw new Error("Truncated PDF image backing");
  return sampleBytes===2?Uint8Array.from(new Uint16Array(bytes.slice().buffer),value=>Math.round(value/257)):bytes;
 };
 let jpeg: typeof source;
 try {
 for(let start=0;start<count;start+=1024/sampleBytes){
  signal.throwIfAborted();if(start%16384===0)await defaultRuntime.yieldTurn(signal);
  pixels.scan(await readPixels(start,Math.min(1024/sampleBytes,count-start)));
 }
 jpeg=source && source.width===width && source.height===height && source.space===page.space && !pixels.alpha && pixels.matchesJpeg(source.pixelHash) ? source : undefined;
 } finally { pixels.hash?.destroy(); }
 const colors=pixels.palette?.bytes;
 const first=3+index*7;
 const alternate=pixels.gray?"/DeviceGray":"/DeviceRGB";
 const base=pixels.icc?`[/ICCBased ${first+6} 0 R]`:alternate;
 const colorSpace=colors?`[/Indexed ${base} ${colors.length/3-1} <${Array.from(colors,byte=>byte.toString(16).padStart(2,"0")).join("")}>]`:base;

 const {resolution,density}=page;
 const scale=resolution?.unit==="cm"?2.54:resolution?.unit==="meter"?0.0254:1;
 const x=(resolution?.x??density)*scale,y=(resolution?.y??density)*scale;
 // ImageMagick defaults both PDF axes when either resolution axis is unset.
 const xDensity=x>0&&y>0?x:72,yDensity=x>0&&y>0?y:72;
 const canvas=page.virtualCanvas;
 const pageWidth=canvas?.width||width,pageHeight=canvas?.height||height;
 // Fit in pixel geometry first, then convert both page and image to points.
 const fit=Math.min(1,pageWidth/width,pageHeight/height);
 const drawnWidth=Math.max(1,Math.round(width*fit))*72/xDensity,drawnHeight=Math.max(1,Math.round(height*fit))*72/yDensity;
 yield object(first,`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth*72/xDensity} ${pageHeight*72/yDensity}] /Resources << /XObject << /Im0 ${first+2} 0 R >> >> /Contents ${first+1} 0 R >>`);
 const content=`q\n${drawnWidth} 0 0 ${drawnHeight} ${canvas?.x??0} ${canvas?.y??0} cm\n/Im0 Do\nQ\n`;
 yield object(first+1,`<< /Length ${encoder.encode(content).length} >>\nstream\n${content}endstream`);
 for(const alpha of pixels.alpha?[false,true]:[false]){
  signal.throwIfAborted();
  const number=first+(alpha?4:2);offsets[alpha?7:5]=offset;
  yield text(`${number} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${alpha?"/DeviceGray":colorSpace} /BitsPerComponent ${!alpha&&!jpeg&&pixels.bilevel?1:8} /Filter /${!alpha&&jpeg?"DCTDecode":"FlateDecode"} /Length ${number+1} 0 R${alpha||!pixels.alpha?"":` /SMask ${first+4} 0 R`} >>\nstream\n`);
  const start=offset;
  if(!alpha&&jpeg){
   for(let start=0;start<jpeg.length;start+=4096){
    signal.throwIfAborted();if(start%65536===0)await defaultRuntime.yieldTurn(signal);
    const length=Math.min(4096,jpeg.length-start),bytes=await storage.read(jpeg.position+start,length,{signal});
    signal.throwIfAborted();if(bytes.length!==length)throw new Error("Truncated PDF JPEG backing");
    offset+=bytes.length;yield new Uint8Array(bytes);
   }
  }else{
  const codec=createByteCodec({direction:"encode",format:"zlib",chunkSize:4096,level:6});
  try{
   for(let index=0,nextYield=0;index<count;){
    signal.throwIfAborted();if(index>=nextYield){await defaultRuntime.yieldTurn(signal);nextYield=index+65536;}
    const pixelCount=Math.min(1024/sampleBytes,count-index,pixels.bilevel?width-index%width:1024),input=await readPixels(index,pixelCount);
    const raw=pixels.samples(input,alpha);
    index+=pixelCount;
    for(const bytes of codec.push(raw)){signal.throwIfAborted();offset+=bytes.length;yield new Uint8Array(bytes);}
   }
   for(const bytes of codec.push(new Uint8Array(),true)){signal.throwIfAborted();offset+=bytes.length;yield new Uint8Array(bytes);}
  }finally{codec.close();}
  }
  const length=offset-start;yield text("\nendstream\nendobj\n");yield object(number+1,String(length));
 }
 if(!pixels.alpha){yield object(first+4,"null");yield object(first+5,"null");}
 if(pixels.icc){
  offsets[9]=offset;
  yield text(`${first+6} 0 obj\n<< /N ${pixels.gray?1:3} /Alternate ${alternate} /Length ${pixels.icc.length} >>\nstream\n`);
  for(let start=0;start<pixels.icc.length;start+=4096){
   signal.throwIfAborted();if(start%65536===0)await defaultRuntime.yieldTurn(signal);
   const bytes=pixels.icc.slice(start,start+4096);offset+=bytes.length;yield bytes;
  }
  yield text("\nendstream\nendobj\n");
 }else yield object(first+6,"null");
 if(pageOffsets!==undefined)await storage.write(pageOffsets+index*56,new Uint8Array(new Float64Array(offsets.slice(3,10)).buffer),{signal});
 }
 signal.throwIfAborted();const xref=offset;
 const entry=(value:number)=>`${String(value).padStart(10,"0")} 00000 n \n`;
 yield text(`xref\n0 ${3+pages*7}\n0000000000 65535 f \n${entry(offsets[1]!)}${entry(offsets[2]!)}`);
 for(let index=0;index<pages;index++){
  signal.throwIfAborted();if(index%1024===0)await defaultRuntime.yieldTurn(signal);
  let values=offsets.slice(3,10);
  if(pageOffsets!==undefined){
   const bytes=await storage.read(pageOffsets+index*56,56,{signal});
   if(bytes.length!==56)throw new Error("Truncated PDF cross-reference backing");
   values=Array.from(new Float64Array(bytes.slice().buffer));
  }
  yield text(values.map(entry).join(""));
 }
 yield text(`trailer\n<< /Size ${3+pages*7} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
