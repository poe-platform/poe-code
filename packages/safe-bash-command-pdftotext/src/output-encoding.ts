import { SYMBOL_OUTPUT_MAPS } from "./symbol-output-maps.js";

const LATIN1_COMPAT_MAP: Readonly<Record<string, string>> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\u2018": "`",
  "\u2019": "'",
  "\u201C": "\"",
  "\u201D": "\"",
  "\u2013": "-",
  "\u2014": "--",
  "\u2022": "\u00B7",
  "\u2026": "...",
  "\u2122": "TM",
  "\u00A0": " "
};

const ASCII7_COMPAT_MAP: Readonly<Record<string, string>> = {
  ...LATIN1_COMPAT_MAP,
  "\u00A9": "(c)",
  "\u00AE": "(R)",
  "\u00B7": "*",
  "\u00BC": "1/4",
  "\u00BD": "1/2",
  "\u00BE": "3/4",
  "\u00C6": "AE",
  "\u00E6": "ae",
  "\u2022": "*"
};

export function encodeUtf16(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i));
  return bytes;
}

export function applyPopplerOutputEncoding(text: string, encoding: string): string {
  const symbols = SYMBOL_OUTPUT_MAPS[encoding];
  if (symbols) {
    let out = "";
    for (const character of text) out += symbols[character] ?? "";
    return out;
  }
  if (encoding !== "ASCII7" && encoding !== "Latin1") return text;
  const ascii = encoding === "ASCII7";
  const mapping = ascii ? ASCII7_COMPAT_MAP : LATIN1_COMPAT_MAP;
  let out = "";
  for (const ch of text) {
    // Preserve explicit fraction and symbol mappings before NFKD decomposition.
    const mapped = mapping[ch];
    if (mapped !== undefined) {
      out += mapped;
    } else if (ch.charCodeAt(0) <= (ascii ? 0x7f : 0xff)) {
      out += ch;
    } else if (ascii) {
      for (const normalized of ch.normalize("NFKD")) {
        if (normalized.charCodeAt(0) <= 0x7f) out += normalized;
      }
    }
  }
  return out;
}

export function applyHtmlOutputEncoding(text: string, encoding: string): string {
  const symbols = SYMBOL_OUTPUT_MAPS[encoding];
  if (!symbols) return applyPopplerOutputEncoding(text, encoding);
  // HTML syntax stays ASCII; non-ASCII text uses the selected symbol map.
  let out = "";
  for (const character of text) out += character.codePointAt(0)! < 128 ? character : symbols[character] ?? "";
  return out;
}

export function encodeHtmlOutput(text: string, encoding: string): Uint8Array {
  const value = applyHtmlOutputEncoding(text, encoding);
  return encoding === "UTF-16" ? encodeUtf16(value)
    : encoding === "UTF-8" ? new TextEncoder().encode(value)
    : Uint8Array.from(value, character => character.charCodeAt(0));
}

export async function* encodePopplerChunks(input: AsyncIterable<Uint8Array>, encoding: string, eol: "unix" | "dos" | "mac"): AsyncGenerator<Uint8Array, void, void> {
  const decoder = new TextDecoder(), encoder = new TextEncoder();
  const ending = eol === "dos" ? "\r\n" : eol === "mac" ? "\r" : "\n";
  function convert(text: string): Uint8Array {
    const value = applyPopplerOutputEncoding(ending === "\n" ? text : text.replaceAll("\n", ending), encoding);
    return encoding === "UTF-16" ? encodeUtf16(value)
      : encoding === "UTF-8" ? encoder.encode(value)
      : Uint8Array.from(value, character => character.charCodeAt(0));
  }
  for await (const chunk of input) {
    const bytes = convert(decoder.decode(chunk, { stream: true })); if (bytes.length) yield bytes;
  }
  const final = convert(decoder.decode()); if (final.length) yield final;
}
