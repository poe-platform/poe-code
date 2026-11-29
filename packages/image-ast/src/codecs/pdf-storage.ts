import {createByteCodec,defaultRuntime} from "@poe-code/compression";
import type {ImageByteStorage,StoredRgbaImage} from "./png-storage.js";

/** Stream image pages with Flate RGB and soft-mask objects. Pixel bytes and
 * multipage cross-reference offsets stay in caller-owned storage. */
export async function* encodePdfFromStorage(image:StoredRgbaImage,storage:ImageByteStorage,signal:AbortSignal):AsyncGenerator<Uint8Array>{
 signal.throwIfAborted();
 const pages=image.storedPdfPages?.length ?? 1;
 if(!Number.isSafeInteger(pages)||pages<=0||!Number.isSafeInteger(pages*48))throw new RangeError("Invalid PDF page count");
 const pageOffsets=pages>1?storage.allocate(pages*48):undefined;
 const encoder=new TextEncoder(),offsets:number[]=[0];let offset=0;
 const text=(value:string)=>{const bytes=encoder.encode(value);offset+=bytes.length;return bytes;};
 const object=(number:number,value:string)=>{offsets[number<3?number:3+(number-3)%6]=offset;return text(`${number} 0 obj\n${value}\nendobj\n`);};
 yield text("%PDF-1.4\n");
 yield object(1,"<< /Type /Catalog /Pages 2 0 R >>");
 offsets[2]=offset;
 yield text("2 0 obj\n<< /Type /Pages /Kids [");
 for(let index=0;index<pages;index++){
  signal.throwIfAborted();if(index%1024===0)await defaultRuntime.yieldTurn(signal);
  yield text(`${3+index*6} 0 R `);
 }
 yield text(`] /Count ${pages} >>\nendobj\n`);
 for(let index=0;index<pages;index++){
 signal.throwIfAborted();
 const page=image.storedPdfPages?await image.storedPdfPages.at(index):image;
 signal.throwIfAborted();
 const {width,height,position}=page,count=width*height,gray=page.space==="b-w"||page.channels===1||page.channels===2;
 if(!Number.isSafeInteger(width)||width<=0||!Number.isSafeInteger(height)||height<=0||!Number.isSafeInteger(count*4)||!Number.isSafeInteger(position)||position<0||!Number.isSafeInteger(position+count*4))throw new RangeError("Invalid PDF backing dimensions");
 const {resolution,density}=page;
 const scale=resolution?.unit==="cm"?2.54:resolution?.unit==="meter"?0.0254:1;
 const x=(resolution?.x??density)*scale,y=(resolution?.y??density)*scale;
 const pageWidth=width*72/(x>0?x:72),pageHeight=height*72/(y>0?y:72);
 const canvas=page.virtualCanvas;
 const first=3+index*6;
 yield object(first,`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${canvas?.width||pageWidth} ${canvas?.height||pageHeight}] /Resources << /XObject << /Im0 ${first+2} 0 R >> >> /Contents ${first+1} 0 R >>`);
 const content=`q\n${pageWidth} 0 0 ${pageHeight} ${canvas?.x??0} ${canvas?.y??0} cm\n/Im0 Do\nQ\n`;
 yield object(first+1,`<< /Length ${encoder.encode(content).length} >>\nstream\n${content}endstream`);
 for(const alpha of [false,true]){
  signal.throwIfAborted();
  const number=first+(alpha?4:2);offsets[alpha?7:5]=offset;
  yield text(`${number} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /${alpha?"DeviceGray":"DeviceRGB"} /BitsPerComponent 8 /Filter /FlateDecode /Length ${number+1} 0 R${alpha?"":` /SMask ${first+4} 0 R`} >>\nstream\n`);
  const start=offset,codec=createByteCodec({direction:"encode",format:"zlib",chunkSize:4096,level:6});
  try{
   for(let index=0;index<count;index+=1024){
    signal.throwIfAborted();if(index%65536===0)await defaultRuntime.yieldTurn(signal);
    const pixels=Math.min(1024,count-index),input=await storage.read(position+index*4,pixels*4,{signal});signal.throwIfAborted();
    if(input.length!==pixels*4)throw new Error("Truncated PDF image backing");
    const raw=new Uint8Array(pixels*(alpha?1:3));
    for(let pixel=0;pixel<pixels;pixel++)if(alpha)raw[pixel]=input[pixel*4+3]!;else for(let channel=0;channel<3;channel++)raw[pixel*3+channel]=input[pixel*4+(gray?0:channel)]!;
    for(const bytes of codec.push(raw)){signal.throwIfAborted();offset+=bytes.length;yield new Uint8Array(bytes);}
   }
   for(const bytes of codec.push(new Uint8Array(),true)){signal.throwIfAborted();offset+=bytes.length;yield new Uint8Array(bytes);}
  }finally{codec.close();}
  const length=offset-start;yield text("\nendstream\nendobj\n");yield object(number+1,String(length));
 }
 if(pageOffsets!==undefined)await storage.write(pageOffsets+index*48,new Uint8Array(new Float64Array(offsets.slice(3,9)).buffer),{signal});
 }
 signal.throwIfAborted();const xref=offset;
 const entry=(value:number)=>`${String(value).padStart(10,"0")} 00000 n \n`;
 yield text(`xref\n0 ${3+pages*6}\n0000000000 65535 f \n${entry(offsets[1]!)}${entry(offsets[2]!)}`);
 for(let index=0;index<pages;index++){
  signal.throwIfAborted();if(index%1024===0)await defaultRuntime.yieldTurn(signal);
  let values=offsets.slice(3,9);
  if(pageOffsets!==undefined){
   const bytes=await storage.read(pageOffsets+index*48,48,{signal});
   if(bytes.length!==48)throw new Error("Truncated PDF cross-reference backing");
   values=Array.from(new Float64Array(bytes.slice().buffer));
  }
  yield text(values.map(entry).join(""));
 }
 yield text(`trailer\n<< /Size ${3+pages*6} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
