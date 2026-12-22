import {expect, it} from "vitest";
import {encodeBmpImage, decodeBmpImage, decodeNetpbmImage} from "./codecs/netpbm.js";
import type {RgbaImage} from "./ast.js";

it("falls back to truecolor when a transformed palette exceeds 256 colors", () => {
 const data=Uint8Array.from(Array.from({length:257},(_,i)=>[i&255,i>>>8,0,255]).flat());
 const image:RgbaImage={width:257,height:1,data,format:"png",space:"srgb",channels:3,depth:"uchar",density:72,hasAlpha:false,isPalette:true};
 const output=encodeBmpImage(image);
 expect(new DataView(output.buffer).getUint16(28,true)).toBe(24);
 expect(decodeBmpImage(output).data).toEqual(data);
});

it("packs odd-width indexed rows bottom-up with independent row padding", () => {
 const data=Uint8Array.from([0,255,0,255,0,255].flatMap(v=>[v,v,v,255]));
 const image:RgbaImage={width:3,height:2,data,format:"png",space:"b-w",channels:1,depth:"uchar",density:72,hasAlpha:false,isPalette:true};
 const output=encodeBmpImage(image),view=new DataView(output.buffer);
 expect(view.getUint16(28,true)).toBe(1);
 expect(Array.from(output.subarray(view.getUint32(10,true)))).toEqual([0xa0,0,0,0,0x40,0,0,0]);
 expect(decodeBmpImage(output).data).toEqual(data);
});

// ImageMagick 7.1.2-35 Q16-HDRI, six GRAYSCALE PAM samples, BMP3 output.
it("keeps direct grayscale PAM in 24-bit storage", () => {
 const input=Buffer.concat([Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 1\nMAXVAL 255\nTUPLTYPE GRAYSCALE\nENDHDR\n"),Buffer.from([0,18,64,129,201,255])]);
 const image=decodeNetpbmImage(input),output=encodeBmpImage(image);
 expect(output.length).toBe(78);
 expect(new DataView(output.buffer).getUint16(28,true)).toBe(24);
 expect(decodeBmpImage(output).data).toEqual(image.data);
});

it.each([[2,1],[6,4],[17,8]] as const)("selects %i-color grayscale palettes at %i bits", (count,bits) => {
 const data=Uint8Array.from(Array.from({length:count},(_,i)=>[i*13,i*13,i*13,255]).flat());
 const image:RgbaImage={width:count,height:1,data,format:"pam",space:"b-w",channels:1,depth:"uchar",density:72,hasAlpha:false,isPalette:true};
 const output=encodeBmpImage(image),view=new DataView(output.buffer);
 expect(view.getUint16(28,true)).toBe(bits);
 expect(view.getUint32(10,true)).toBe(54+4*2**bits);
 expect(decodeBmpImage(output).data).toEqual(data);
});
