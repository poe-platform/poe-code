/** Wang OJPEG strips reset entropy state but share an interchange header and SOS.
 * Read only JPEG segments: TIFF table-offset arrays can sit between header and scan.
 * A strip-local SOF lets the ordinary JPEG decoder reset predictors at each strip.
 */
export function* tiffOldJpegHeader(size:number,start:number,length:number,scan:number,scanLength:number,width:number,rows:number):Generator<number,Uint8Array,number|undefined> {
 const header:number[]=[];
 function* byte(at:number):Generator<number,number,number|undefined> {
  if(!Number.isSafeInteger(at)||at<0||at>=size)throw new Error("Truncated TIFF old-style JPEG header");
  const value=yield at;if(value===undefined)throw new Error("Truncated TIFF old-style JPEG header");return value;
 }
 if(!Number.isSafeInteger(length)||length<2||length>65536||start>size-length||!Number.isSafeInteger(rows)||rows<1||rows>65535)throw new Error("Invalid TIFF old-style JPEG header range");
 if((yield* byte(start))!==255||(yield* byte(start+1))!==216)throw new Error("Invalid TIFF old-style JPEG signature");
 header.push(255,216);let at=start+2,frame=false;
 while(at<start+length){
  if((yield* byte(at))!==255)throw new Error("Invalid TIFF old-style JPEG marker");
  const marker=yield* byte(at+1),n=((yield* byte(at+2))<<8)|(yield* byte(at+3));
  if(n<2||at+2+n>start+length)throw new Error("Truncated TIFF old-style JPEG segment");
  if(marker===218||marker===217)throw new Error("Unsupported TIFF old-style JPEG interchange scan");
  const base=header.length;
  for(let i=0;i<n+2;i++)header.push(yield* byte(at+i));
  if(marker===192){
   if(n<11||header[base+4]!==8||((header[base+7]!<<8)|header[base+8]!)!==width)throw new Error("Invalid TIFF old-style JPEG frame");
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
