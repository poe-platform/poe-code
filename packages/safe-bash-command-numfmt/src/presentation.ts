import {quoteBytes} from "safe-bash-byte-codec-engine/quote";
const encoder = new TextEncoder();

export function blank(character: string | undefined): boolean { return character === " " || character === "\t"; }

const nonAsciiPattern = /[\u0080-\uffff]/;

export function byteText(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len < 64) {
    let s = "";
    for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[i]!);
    return s;
  }
  let isAscii = true;
  for (let i = 0; i < len; i++) {
    if (bytes[i]! >= 0x80) { isAscii = false; break; }
  }
  if (isAscii) return utf8Decoder.decode(bytes);
  let text = "";
  for (let offset = 0; offset < len; offset += 4096) text += Reflect.apply(String.fromCharCode, undefined, bytes.subarray(offset, offset + 4096));
  return text;
}

export function textBytes(text: string): Uint8Array {
  if (!nonAsciiPattern.test(text)) return encoder.encode(text);
  const bytes = new Uint8Array(text.length);
  for (let offset = 0; offset < text.length; offset++) bytes[offset] = text.charCodeAt(offset);
  return bytes;
}

export function utf8Size(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function quote(text: string, unicode: boolean): string {
  return byteText(quoteBytes(textBytes(text), false, unicode));
}

export class NumfmtDiagnostic extends Error {
  constructor(message: string, readonly status = 1, readonly help = false, readonly extra = "") { super(message); }
}

