/** Wang OJPEG strips reset entropy state but share an interchange header and SOS.
 * Read only JPEG segments: TIFF table-offset arrays can sit between header and scan.
 * Returns undefined for a validated complete single-strip interchange JPEG.
 * A strip-local SOF lets the ordinary JPEG decoder reset predictors at each strip.
 */
export function* tiffOldJpegHeader(size:number,start:number,length:number,scan:number,scanLength:number,width:number,rows:number,singleStrip:boolean):Generator<number,Uint8Array|undefined,number|undefined> {
 const header:number[]=[];
 function* byte(at:number):Generator<number,number,number|undefined> {
  if(!Number.isSafeInteger(at)||at<0||at>=size)throw new Error("Truncated TIFF old-style JPEG header");
  const value=yield at;if(value===undefined)throw new Error("Truncated TIFF old-style JPEG header");return value;
 }
 if(!Number.isSafeInteger(length)||length<2||!Number.isSafeInteger(start)||start<0||start>size-length||!Number.isSafeInteger(rows)||rows<1||rows>65535)throw new Error("Invalid TIFF old-style JPEG header range");
 if((yield* byte(start))!==255||(yield* byte(start+1))!==216)throw new Error("Invalid TIFF old-style JPEG signature");
 header.push(255,216);let at=start+2,frame=false,frameRows=0;
 while(at<start+length){
  if((yield* byte(at))!==255)throw new Error("Invalid TIFF old-style JPEG marker");
  if(at+4>start+length)throw new Error("Truncated TIFF old-style JPEG marker");
  const marker=yield* byte(at+1),n=((yield* byte(at+2))<<8)|(yield* byte(at+3));
  if(n<2||at+2+n>start+length)throw new Error("Truncated TIFF old-style JPEG segment");
  // HP stores the complete image in the interchange region. Keep that source
  // bounded and use it directly, without assembling strips or resetting predictors.
  if(marker===218&&singleStrip){
   if(!frame||frameRows!==rows||n<6||n>12)throw new Error("Invalid TIFF old-style JPEG interchange frame or scan");
   if((yield* byte(start+length-2))!==255||(yield* byte(start+length-1))!==217)throw new Error("Truncated TIFF old-style JPEG interchange scan");
   return undefined;
  }
  if(header.length+n+2>65536)throw new Error("Invalid TIFF old-style JPEG header range");
  if(marker===218||marker===217)throw new Error("Unsupported TIFF old-style JPEG interchange scan");
  const base=header.length;
  for(let i=0;i<n+2;i++)header.push(yield* byte(at+i));
  if(marker===192){
   if(n<11||header[base+4]!==8||((header[base+7]!<<8)|header[base+8]!)!==width)throw new Error("Invalid TIFF old-style JPEG frame");
   frameRows=(header[base+5]!<<8)|header[base+6]!;
   header[base+5]=rows>>>8;header[base+6]=rows&255;frame=true;
  }
  at+=n+2;
 }
 if(!frame)throw new Error("Missing TIFF old-style JPEG frame");
 if(!Number.isSafeInteger(scanLength)||scanLength<4||scan>size-scanLength||(yield* byte(scan))!==255||(yield* byte(scan+1))!==218)throw new Error("Missing TIFF old-style JPEG scan");
 const n=((yield* byte(scan+2))<<8)|(yield* byte(scan+3));
 if(n<6||n>12||n+2>scanLength)throw new Error("Invalid TIFF old-style JPEG scan length");
 for(let i=0;i<n+2;i++)header.push(yield* byte(scan+i));
 return new Uint8Array(header);
}

/** Table-only OJPEG stores entropy in tiles/strips and JPEG tables in TIFF tags. */
export function* tiffOldJpegTables(size:number,tags:Map<number,number[]>,width:number,height:number):Generator<number,Uint8Array,number|undefined> {
 const header:number[]=[255,216];
 function* byte(at:number):Generator<number,number,number|undefined>{
  if(!Number.isSafeInteger(at)||at<=0||at>=size)throw new Error("Truncated TIFF old-style JPEG table");
  const value=yield at;if(value===undefined)throw new Error("Truncated TIFF old-style JPEG table");return value;
 }
 const segment=(marker:number,data:number[])=>{const n=data.length+2;header.push(255,marker,n>>>8,n&255,...data);};
 if((tags.get(512)?.[0]??1)!==1||![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=65535))throw new Error("Unsupported TIFF old-style JPEG frame");
 for(const tag of [519,520,521]){
  const offsets=tags.get(tag);
  if(!offsets||offsets.length!==3)throw new Error("Missing TIFF old-style JPEG tables");
  for(let id=0;id<3;id++){
   const at=offsets[id]!,data:number[]=[(tag===521?16:0)+id];
   if(tag===519){for(let i=0;i<64;i++)data.push(yield* byte(at+i));}
   else {
    let count=0;
    for(let i=0;i<16;i++){const n=yield* byte(at+i);data.push(n);count+=n;}
    if(count===0||count>256)throw new Error("Invalid TIFF old-style JPEG Huffman table");
    for(let i=0;i<count;i++)data.push(yield* byte(at+16+i));
   }
   segment(tag===519?219:196,data);
  }
 }
 const sampling=tags.get(530)??[2,2];
 if(sampling.length!==2||!sampling.every(n=>[1,2,4].includes(n)))throw new Error("Unsupported TIFF old-style JPEG subsampling");
 const restart=tags.get(515)?.[0]??0;
 if(!Number.isInteger(restart)||restart<0||restart>65535)throw new Error("Invalid TIFF old-style JPEG restart interval");
 if(restart)segment(221,[restart>>>8,restart&255]);
 segment(192,[8,height>>>8,height&255,width>>>8,width&255,3,0,sampling[0]!*16+sampling[1]!,0,1,17,1,2,17,2]);
 segment(218,[3,0,0,1,17,2,34,0,63,0]);
 return new Uint8Array(header);
}

/** libtiff converts OJPEG's raw samples using TIFF coefficients and reference ranges.
 * Quantize the lookup tables before combining channels, as in libtiff's RGBA reader.
 */
export function tiffOldJpegColor(tags:Map<number,number[]>):(y:number,cb:number,cr:number)=>number {
 const luma=(tags.get(529)??[.299,.587,.114]).map(Math.fround),ref=(tags.get(532)??[0,255,128,255,128,255]).map(Math.fround);
 if(luma.length!==3||ref.length!==6||!luma.every(n=>Number.isFinite(n)&&n>0)||!ref.every(Number.isFinite))throw new Error("Invalid TIFF old-style JPEG color tags");
 const f=Math.fround,fix=(n:number)=>Math.trunc(Math.max(0,Math.min(2,n))*65536+.5);
 const red=f(2-2*luma[0]!),blue=f(2-2*luma[2]!);
 const dr=fix(red),db=fix(blue),dgr=-fix(f(f(luma[0]!*red)/luma[1]!)),dgb=-fix(f(f(luma[2]!*blue)/luma[1]!));
 const yTable=new Int32Array(256),rTable=new Int32Array(256),bTable=new Int32Array(256),grTable=new Int32Array(256),gbTable=new Int32Array(256);
 const scale=(value:number,channel:number,range:number)=>Math.trunc(Math.max(-4096,Math.min(4096,f(f((value-Math.trunc(ref[channel]!))*range)/(f(ref[channel+1]!-ref[channel]!)||1)))));
 for(let i=0;i<256;i++){
  const cb=scale(i,2,127),cr=scale(i,4,127);
  yTable[i]=scale(i,0,255);rTable[i]=(dr*cr+32768)>>16;bTable[i]=(db*cb+32768)>>16;grTable[i]=dgr*cr;gbTable[i]=dgb*cb+32768;
 }
 const clamp=(n:number)=>Math.max(0,Math.min(255,n));
 return (y,cb,cr)=>{const luminance=yTable[y]!,b=cb+128,r=cr+128;return clamp(luminance+rTable[r]!)|(clamp(luminance+((gbTable[b]!+grTable[r]!)>>16))<<8)|(clamp(luminance+bTable[b]!)<<16);};
}
