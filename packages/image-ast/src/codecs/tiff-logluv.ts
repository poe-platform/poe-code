/** SGILog has four MSB-first byte planes per row, regardless of TIFF endian.
 * Store the packed word in each six-byte scratch pixel until RGB conversion.
 * Steps keep both buffered and caller-backed decoding bounded by the strip.
 */
export function* tiffSgiLogSteps(length: number, rowBytes: number, expected: number): Generator<{read: number} | {write: number; value: number}, void, number> {
 let at=0;
 function* byte():Generator<{read:number},number,number> {
  if(at>=length)throw new Error("Truncated TIFF SGILog byte plane");
  return yield {read:at++};
 }
 for(let row=0;row<expected;row+=rowBytes)for(let plane=0;plane<4;plane++){
  let x=0;
  while(x<rowBytes/6){
   const code=yield* byte(),count=code>=128?code-126:code;
   if(count>rowBytes/6-x)throw new Error("Invalid TIFF SGILog run exceeds row");
   if(code>=128){
    const value=yield* byte();
    for(let i=0;i<count;i++)yield {write:row+(x++)*6+plane,value};
   }else for(let i=0;i<count;i++)yield {write:row+(x++)*6+plane,value:yield* byte()};
  }
 }
}

export function tiffLogLuvToRgb(logL:number,encodedU:number,encodedV:number,max:number):[number,number,number] {
 if((logL&0x8000)||(logL&0x7fff)===0)return [0,0,0];
 const luminance=2**((logL+.5)/256-64),u=(encodedU+.5)/410,v=(encodedV+.5)/410;
 // Match libtiff's generic RGBA path: float XYZ, CCIR-709 primaries,
 // gamma 2.0 and eight-bit display precision, expanded for 16-bit output.
 const x=Math.fround(9*u/(4*v)*luminance),y=Math.fround(luminance),z=Math.fround((12-3*u-20*v)/(4*v)*luminance);
 const rgb=(value:number)=>(value<=0?0:value>=1?255:Math.floor(256*Math.sqrt(value)))*(max/255);
 return [rgb(2.690*x-1.276*y-.414*z),rgb(-1.022*x+1.978*y+.044*z),rgb(.061*x-.224*y+1.163*z)];
}
