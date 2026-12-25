const PDF_DOC_ENCODING_MAP: Readonly<Record<number, number>> = {
  0x18: 0x02d8,
  0x19: 0x02c7,
  0x1a: 0x02c6,
  0x1b: 0x02d9,
  0x1c: 0x02dd,
  0x1d: 0x02db,
  0x1e: 0x02da,
  0x1f: 0x02dc,
  0x7f: 0xfffd,
  0x80: 0x2022,
  0x81: 0x2020,
  0x82: 0x2021,
  0x83: 0x2026,
  0x84: 0x2014,
  0x85: 0x2013,
  0x86: 0x0192,
  0x87: 0x2044,
  0x88: 0x2039,
  0x89: 0x203a,
  0x8a: 0x2212,
  0x8b: 0x2030,
  0x8c: 0x201e,
  0x8d: 0x201c,
  0x8e: 0x201d,
  0x8f: 0x2018,
  0x90: 0x2019,
  0x91: 0x201a,
  0x92: 0x2122,
  0x93: 0xfb01,
  0x94: 0xfb02,
  0x95: 0x0141,
  0x96: 0x0152,
  0x97: 0x0160,
  0x98: 0x0178,
  0x99: 0x017d,
  0x9a: 0x0131,
  0x9b: 0x0142,
  0x9c: 0x0153,
  0x9d: 0x0161,
  0x9e: 0x017e,
  0x9f: 0xfffd,
  0xa0: 0x20ac,
  0xad: 0xfffd,
};

export const PDF_DOC_ENCODING_REVERSE = new Map<number, number>(
  Array.from({ length: 256 }, (_, byte) => [PDF_DOC_ENCODING_MAP[byte] ?? byte, byte])
);

/** Stateful PDF text-string decoding. Only a BOM, split code unit/surrogate,
 * and one output chunk survive between input ranges. */
export class PdfStringDecoder {
  private readonly prefix = new Uint8Array(3);
  private prefixLength = 0;
  private encoding: "doc" | "be" | "le" | "utf8" | undefined;
  private utf8: TextDecoder | undefined;
  private odd: number | undefined;
  private high: number | undefined;

  private *start(): Generator<string> {
    const bytes = this.prefix.subarray(0, this.prefixLength);
    let skip = 0;
    if (bytes.length >= 2 && bytes[0] === 254 && bytes[1] === 255) { this.encoding = "be"; skip = 2; }
    else if (bytes.length >= 2 && bytes[0] === 255 && bytes[1] === 254) { this.encoding = "le"; skip = 2; }
    else if (bytes.length >= 3 && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) { this.encoding = "utf8"; this.utf8 = new TextDecoder("utf-8"); skip = 3; }
    else this.encoding = "doc";
    yield* this.decode(bytes.subarray(skip));
  }

  *push(bytes: Uint8Array): Generator<string> {
    let at = 0;
    if (!this.encoding) {
      while (this.prefixLength < 3 && at < bytes.length) this.prefix[this.prefixLength++] = bytes[at++]!;
      if (this.prefixLength < 3) return;
      yield* this.start();
    }
    yield* this.decode(bytes.subarray(at));
  }

  private *decode(bytes: Uint8Array): Generator<string> {
    if (this.encoding === "utf8") {
      for (let at = 0; at < bytes.length; at += 2048) {
        const text = this.utf8!.decode(bytes.subarray(at, at + 2048), { stream: true });
        if (text) yield text;
      }
      return;
    }
    let text = "";
    for (const byte of bytes) {
      if (this.encoding === "doc") text += String.fromCharCode(PDF_DOC_ENCODING_MAP[byte] ?? byte);
      else {
        if (this.odd === undefined) { this.odd = byte; continue; }
        const unit = this.encoding === "be" ? (this.odd << 8) | byte : (byte << 8) | this.odd;
        this.odd = undefined;
        if (this.high !== undefined) {
          if (unit >= 0xdc00 && unit <= 0xdfff) { text += String.fromCharCode(this.high, unit); this.high = undefined; }
          else { text += "\ufffd"; this.high = undefined; text += this.unit(unit); }
        } else text += this.unit(unit);
      }
      if (text.length >= 2048) { yield text; text = ""; }
    }
    if (text) yield text;
  }

  private unit(value: number): string {
    if (value >= 0xd800 && value <= 0xdbff) { this.high = value; return ""; }
    return value >= 0xdc00 && value <= 0xdfff ? "\ufffd" : String.fromCharCode(value);
  }

  *finish(): Generator<string> {
    if (!this.encoding) yield* this.start();
    if (this.utf8) { const text = this.utf8.decode(); if (text) yield text; }
    if (this.high !== undefined) { this.high = undefined; yield "\ufffd"; }
    // PDF recovery ignores a trailing incomplete UTF-16 byte.
    this.odd = undefined;
  }
}

