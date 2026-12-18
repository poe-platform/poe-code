import { unicodeNames } from "./unicode-names-data.js";

// CPython 3.14.2 / Unicode 16.0.0 algorithmic names are case-sensitive.
const hangul = [
  ["G", "GG", "N", "D", "DD", "R", "M", "B", "BB", "S", "SS", "", "J", "JJ", "C", "K", "T", "P", "H"],
  ["A", "AE", "YA", "YAE", "EO", "E", "YEO", "YE", "O", "WA", "WAE", "OE", "YO", "U", "WEO", "WE", "WI", "YU", "EU", "YI", "I"],
  ["", "G", "GG", "GS", "N", "NJ", "NH", "D", "L", "LG", "LM", "LB", "LS", "LT", "LP", "LH", "M", "B", "BS", "S", "SS", "NG", "J", "C", "K", "T", "P", "H"]
];
const ideographs = [[0x3400, 0x4dbf], [0x4e00, 0x9fff], [0x20000, 0x2a6df], [0x2a700, 0x2b739],
  [0x2b740, 0x2b81d], [0x2b820, 0x2cea1], [0x2ceb0, 0x2ebe0], [0x2ebf0, 0x2ee5d],
  [0x30000, 0x3134a], [0x31350, 0x323af]] as const;

export function unicodeName(name: string, tick: () => void): number | undefined {
  if (name.startsWith("HANGUL SYLLABLE ")) {
    let offset = 16, code = 0;
    for (const syllables of hangul) {
      let found = -1, length = -1;
      for (const [index, syllable] of syllables.entries()) {
        tick();
        if (syllable.length > length && name.startsWith(syllable, offset)) {
          found = index; length = syllable.length;
        }
      }
      if (found < 0) return undefined;
      offset += length;
      code = code * syllables.length + found;
    }
    return offset === name.length ? 0xac00 + code : undefined;
  }
  if (name.startsWith("CJK UNIFIED IDEOGRAPH-")) {
    if (name.length !== 26 && name.length !== 27) return undefined;
    let code = 0;
    for (let index = 22; index < name.length; index++) {
      tick();
      const digit = "0123456789ABCDEF".indexOf(name[index]!);
      if (digit < 0) return undefined;
      code = code * 16 + digit;
    }
    return ideographs.some(([start, end]) => { tick(); return code >= start && code <= end; }) ? code : undefined;
  }
  // The parser admits ASCII names only, matching CPython's ASCII case folding.
  const key = name.toUpperCase();
  return Object.hasOwn(unicodeNames, key) ? unicodeNames[key] : undefined;
}
