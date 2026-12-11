import type { PdfEvaluationRequest, PdfEvaluationResult } from "../content/evaluator.js";
import { iterateCMapCharacters } from "./cmap.js";
import type { ResolvedPageFont } from "./resolve.js";
import { decodeWinAnsiByte } from "./standard14.js";
import type { StoredCMap } from "./stored-cmap.js";

type PdfFontDecodingRequest = Extract<PdfEvaluationRequest, { kind: "cmap-lookup" | "cmap-character" | "font-unicode" }>;

/** Decode content character codes without applying layout or whitespace normalization. */
export function* decodeFontCharacters(
  bytes: Uint8Array,
  font: ResolvedPageFont | undefined
): Generator<{ byteLength: number; charCode: number; cid?: number; isSpace: boolean; unicode: string } | PdfFontDecodingRequest, void, PdfEvaluationResult> {
  function* lookup(map:StoredCMap,code:number):Generator<PdfFontDecodingRequest, number|string|undefined, PdfEvaluationResult>{
    const reply=yield {kind:"cmap-lookup",map,code};
    if(!reply||!("kind" in reply)||reply.kind!=="resolved")throw new TypeError("Expected CMap value");
    return reply.node?.kind==="number"?reply.node.value:reply.node?.kind==="name"?reply.node.decoded:undefined;
  }
  function* difference(code:number):Generator<PdfFontDecodingRequest, string|undefined, PdfEvaluationResult>{
    if(font?.storedEncoding){
      const reply=yield {kind:"font-unicode",lookup:font.storedEncoding.unicode,code};
      if(!reply||!("kind" in reply)||reply.kind!=="resolved")throw new TypeError("Expected font encoding label");
      if(reply.node?.kind==="name")return reply.node.decoded;
    }
    if(font?.differences.has(code))return font.differences.get(code);
    const embedded=font?.embeddedCff;
    if(embedded && "storedCff" in embedded && embedded.getUnicode){
      const reply=yield {kind:"font-unicode",lookup:embedded.getUnicode,code};
      if(!reply||!("kind" in reply)||reply.kind!=="resolved")throw new TypeError("Expected font Unicode label");
      if(reply.node?.kind==="name")return reply.node.decoded;
    }
    return font?.differences.get(code);
  }
  function utf16Label(code: number): string {
    if (code <= 0xffff) return code >= 0xd800 && code <= 0xdfff ? "" : String.fromCharCode(code);
    const high = code >>> 16, low = code & 0xffff;
    return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff
      ? String.fromCharCode(high, low) : "";
  }
  if(font?.storedEncodingCMap||font?.storedCMap){
    for(let offset=0;offset<bytes.length;){
      let code=bytes[offset]!,length=1;
      const encoding=font.storedEncodingCMap;
      const characterMap=encoding??(font.isTwoByteCid&&!font.encodingCMap?font.storedCMap:undefined);
      if(characterMap){const reply=yield {kind:"cmap-character",map:characterMap,bytes,offset};
        if(!reply||!("kind" in reply)||reply.kind!=="resolved"||reply.node?.kind!=="array")throw new TypeError("Expected CMap character");
        const [c,l]=reply.node.items;if(c?.kind!=="number"||l?.kind!=="number")throw new TypeError("Expected CMap code and length");code=c.value;length=l.value;
      }else if(font.encodingCMap){const result={charcode:0,length:0};font.encodingCMap.readCharCode({charCodeAt:(at:number)=>bytes[at]??NaN},offset,result);code=result.charcode;length=result.length;}
      if(offset+length>bytes.length)break;
      const encoded=encoding?yield* lookup(encoding,code):font.encodingCMap?.lookup(code);
      const hasEncoding=!!(encoding||font.encodingCMap),cid=hasEncoding?(typeof encoded==="number"?encoded:0):code;
      const mapped=font.hasIdentityToUnicode?(code<=0xffff?String.fromCharCode(code):""):font.storedCMap?yield* lookup(font.storedCMap,code):font.cmap?.map.get(code);
      const fallback=font.isTwoByteCid?((font.storedCMap||font.cmap)?"":font.isUnicodeEncoding?utf16Label(code):font.cidUnicode?.[cid]??""):((yield* difference(code))??decodeWinAnsiByte(code));
      yield {byteLength:length,charCode:code,...(hasEncoding?{cid}:{}),isSpace:hasEncoding?length===1&&bytes[offset]===0x20:!font.isTwoByteCid&&code===0x20,unicode:typeof mapped==="string"?mapped:fallback};
      offset+=length;
    }
    return;
  }
  if (font?.encodingCMap) {
    const encoding = font.encodingCMap;
    let byteLength = 0;
    for (const { charCode, isSpace } of iterateCMapCharacters(encoding, bytes, length => { byteLength = length; })) {
      const value = encoding.lookup(charCode);
      const cid = typeof value === "number" ? value : 0;
      const unicode = font.hasIdentityToUnicode ? (charCode <= 0xffff ? String.fromCharCode(charCode) : "") : font.cmap ? font.cmap.map.get(charCode) ?? "" : (font.isUnicodeEncoding ? utf16Label(charCode) : font.cidUnicode?.[cid] ?? "");
      yield { byteLength, charCode, cid, isSpace, unicode };
    }
    return;
  }
  if (font?.cmap) {
    if (!font.isTwoByteCid) {
      for (let i = 0; i < bytes.length; i++) {
        const code = bytes[i]!;
        const unicode = font.cmap.map.get(code) ?? ((yield* difference(code)) ?? decodeWinAnsiByte(code));
        yield { byteLength: 1, charCode: code, isSpace: code === 0x20, unicode };
      }
      return;
    }
    let byteLength = 0;
    for (const item of font.cmap.iterateBytes(bytes, length => { byteLength = length; })) yield {
      byteLength, charCode: item.charCode, isSpace: false, unicode: item.unicode,
    };
    return;
  }
  if (font?.isTwoByteCid) {
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      let cid = (bytes[i]! << 8) | bytes[i + 1]!, byteLength = 2;
      // A named identity ToUnicode labels source codes, never subset glyph IDs.
      let unicode = font.hasIdentityToUnicode ? String.fromCharCode(cid) : font.cidUnicode?.[cid] ?? "";
      if (font.isUnicodeEncoding && !font.hasIdentityToUnicode) {
        if (cid >= 0xd800 && cid <= 0xdbff) {
          if (i + 3 >= bytes.length) break;
          const low = (bytes[i + 2]! << 8) | bytes[i + 3]!;
          if (low >= 0xdc00 && low <= 0xdfff) {
            unicode = String.fromCharCode(cid, low);
            cid = cid * 65536 + low;
            byteLength = 4;
            i += 2;
          }
        } else if (cid < 0xdc00 || cid > 0xdfff) unicode = String.fromCharCode(cid);
      }
      yield { byteLength, charCode: cid, isSpace: false, unicode };
    }
    return;
  }
  for (let i = 0; i < bytes.length; i++) {
    const code = bytes[i]!;
    yield { byteLength: 1, charCode: code, isSpace: code === 0x20, unicode: (yield* difference(code)) ?? decodeWinAnsiByte(code) };
  }
}
