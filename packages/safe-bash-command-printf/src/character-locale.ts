import { decode, encode } from "safe-bash-command-iconv/codec";
import { encoding, type Encoding } from "safe-bash-command-iconv/options";
import { UsageError } from "safe-bash-io-engine/internal";
import { yieldTurn } from "safe-bash-contracts/yield";

const encoder = new TextEncoder();

export function characterEncoding(locale: string): Encoding {
  if (locale === "C" || locale === "POSIX") return "ascii";
  const name = locale.split("@")[0]!;
  const dot = name.indexOf(".");
  // An unspecified codeset keeps the shell's portable UTF-8 default.
  if (dot < 0) return "utf8";
  try {
    const codec = encoding(name.slice(dot + 1));
    if (!codec.startsWith("utf16") && !codec.startsWith("utf32") && codec !== "utf7" && codec !== "iso2022jp") return codec;
  } catch { /* Report the command's locale rather than an iconv option. */ }
  throw new UsageError(`unsupported character locale: ${locale}`);
}

export async function encodeLocale(text: string, codec: Encoding, signal: AbortSignal): Promise<Uint8Array> {
  if (codec === "utf8" || codec === "ascii") return encoder.encode(text);
  const bytes = new Uint8Array(text.length * 3);
  let offset = 0, work = 0;
  for (const character of text) {
    if (work++ % 1024 === 0) await yieldTurn(signal);
    const encoded = encode(character.codePointAt(0)!, codec);
    if (!encoded) throw new UsageError("Invalid or incomplete multibyte or wide character");
    bytes.set(encoded, offset);
    offset += encoded.length;
  }
  return bytes.subarray(0, offset);
}

// Rewrite only Unicode escapes; literal and octal/hex bytes retain their original encoding.
export async function legacyEscapes(text: string | Uint8Array, codec: Encoding, signal: AbortSignal): Promise<Uint8Array> {
  const input = typeof text === "string" ? encoder.encode(text) : text;
  const bytes: number[] = [];
  let work = 0;
  for (let offset = 0; offset < input.length;) {
    if (work++ % 1024 === 0) await yieldTurn(signal);
    const first = input[offset++]!;
    bytes.push(first);
    if (first !== 92 || offset === input.length) continue;
    const code = input[offset++]!;
    if (code !== 117 && code !== 85) { bytes.push(code); continue; }
    const start = offset, maximum = code === 117 ? 4 : 8;
    let point = 0;
    while (offset - start < maximum && offset < input.length) {
      const digit = "0123456789abcdef".indexOf(String.fromCharCode(input[offset]!).toLowerCase());
      if (digit < 0) break;
      point = point * 16 + digit;
      offset++;
    }
    const encoded = offset > start ? encode(point, codec) : undefined;
    if (!encoded) {
      bytes.push(code);
      for (let index = start; index < offset; index++) bytes.push(input[index]!);
    } else {
      bytes.pop();
      for (const byte of encoded) bytes.push(92, 120, ...encoder.encode(byte.toString(16).padStart(2, "0")));
    }
  }
  return Uint8Array.from(bytes);
}

export async function legacyWide(bytes: Uint8Array, codec: Encoding, character: boolean, precision: number | undefined, signal: AbortSignal): Promise<{ bytes: Uint8Array; characters: number }> {
  const take = Math.min(character ? 1 : bytes.length, precision ?? (character ? 1 : bytes.length));
  if (character && !bytes.length) return { bytes: take ? Uint8Array.of(0) : bytes, characters: take };
  let characters = 0, end = 0, work = 0;
  for (let offset = 0; offset < bytes.length;) {
    if (work++ % 1024 === 0) await yieldTurn(signal);
    const unit = decode(bytes, offset, codec, false);
    if ("error" in unit) {
      // Bash retries invalid operands as signed bytes; non-ASCII bytes cannot be re-encoded.
      const selected = bytes.subarray(0, take);
      return { bytes: selected.some(byte => byte >= 128) ? bytes.subarray(0, 0) : selected, characters: selected.length };
    }
    offset += unit.count;
    if (characters < take) { characters++; end = offset; }
    if (character) break;
  }
  return { bytes: bytes.subarray(0, end), characters };
}

export async function legacyQuote(bytes: Uint8Array, codec: Encoding, signal: AbortSignal, alternate: boolean): Promise<Uint8Array> {
  // Match the UTF-8 quoter's printable categories, retaining each original byte unit.
  const printable = (point: number): boolean => !/[\p{Cc}\p{Cn}\p{Zl}\p{Zp}]/u.test(String.fromCodePoint(point));
  let ansi = false, work = 0;
  for (let offset = 0; offset < bytes.length;) {
    if (work++ % 1024 === 0) await yieldTurn(signal);
    const unit = decode(bytes, offset, codec, false);
    if ("error" in unit || unit.value === undefined || !printable(unit.value)) { ansi = true; break; }
    offset += unit.count;
  }
  if (!bytes.length) return encoder.encode("''");
  if (alternate && !ansi && bytes.length === 1 && bytes[0] === 39) return encoder.encode("\\'");
  const output: number[] = [...encoder.encode(ansi ? "$'" : alternate ? "'" : "")];
  for (let offset = 0; offset < bytes.length;) {
    if (work++ % 1024 === 0) await yieldTurn(signal);
    const first = bytes[offset]!;
    const unit = decode(bytes, offset, codec, false);
    const count = "error" in unit ? 1 : unit.count;
    if ("error" in unit || unit.value === undefined || !printable(unit.value)) {
      const control = ({7: "a", 8: "b", 9: "t", 10: "n", 11: "v", 12: "f", 13: "r", 27: "E"} as Record<number, string>)[first];
      if (count === 1 && control) output.push(92, control.charCodeAt(0));
      else for (const byte of bytes.subarray(offset, offset + count)) output.push(92, 48 + (byte >> 6), 48 + (byte >> 3 & 7), 48 + (byte & 7));
    } else {
      if (ansi) { if (first === 39 || first === 92) output.push(92); }
      else if (alternate) { if (first === 39) output.push(39, 92, 39); }
      else {
        const safe = first >= 128 || first >= 48 && first <= 57 || first >= 65 && first <= 90 || first >= 97 && first <= 122
          || "_./@%+=:-".includes(String.fromCharCode(first)) || first === 35 && offset > 0
          || first === 126 && offset > 0 && bytes[offset - 1] !== 58 && bytes[offset - 1] !== 61;
        if (!safe) output.push(92);
      }
      for (let index = offset; index < offset + count; index++) output.push(bytes[index]!);
    }
    offset += count;
  }
  if (ansi || alternate) output.push(39);
  return Uint8Array.from(output);
}
