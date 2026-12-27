import type { TextEncoder as LegacyTextEncoder } from "@kayahr/text-encoding";
import { localeEncoding } from "./locale.js";
import type { ConversionOptions, Direction } from "./internal.js";
import { LineEndingError } from "./internal.js";
import { Lifecycle, Reader, Writer } from "./io.js";
import { encodingLabels, readEncoding } from "./encoding.js";

import { dos2unixIso, unix2dosIso } from "./iso.js";

export interface ConversionResult { readonly kind: "ok" | "binary" | "unicode" | "bom-error"; readonly encoding: string }

export async function convert(direction: Direction, reader: Reader, writer: Writer, life: Lifecycle, options: ConversionOptions, name: string, stdio: boolean): Promise<ConversionResult> {
  let high = 1;
  if (stdio) reader.beforeRead = () => writer.flush();
  const diagnostic = async (message: string) => { if (stdio) await writer.flush(); await life.diagnostic(`${direction}: ${message}\n`); };
  const input = await readEncoding(reader);
  if (input.error) {
    if (!options.quiet) await diagnostic("can not read from input file: Success");
    return { kind: "bom-error", encoding: "" };
  }
  const bom = input.bom === "bytes" ? options.assume : input.bom;
  if (options.verbose) {
    if (options.assume !== "bytes") await diagnostic(`Assuming UTF-16${options.assume === "le" ? "LE" : "BE"} encoding.`);
    if (input.bom !== "bytes") await diagnostic(`Input file ${name} has ${encodingLabels[input.bom]} BOM.`);
  }
  const wide = bom === "le" || bom === "be";
  const encoding = wide ? bom === "le" ? "UTF-16LE" : "UTF-16BE" : "";
  const codeset = localeEncoding(life.budget.context.env);
  const utf8 = codeset === "UTF-8";
  const latin1 = codeset === "ISO-8859-1";
  let encoder: LegacyTextEncoder | undefined;
  if (wide && !options.keepUtf16 && !utf8 && !latin1 && codeset !== "ANSI_X3.4-1968") {
    try { encoder = new (await import("@kayahr/text-encoding")).TextEncoder(codeset); }
    catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new LineEndingError(`unsupported locale encoding: ${codeset}`);
    }
    // Per-character conversion requires a stateless, ASCII-compatible codeset.
    if (encoder.encoding.startsWith("utf-16") || encoder.encoding === "iso-2022-jp" || encoder.encoding === "x-user-defined") {
      throw new LineEndingError(`unsupported locale encoding: ${codeset}`);
    }
  }
  if (options.addBom || options.keepBom && bom !== "bytes") {
    const outputBom = options.keepUtf16 && wide ? bom
      : bom === "gb" || codeset === "GB18030" && bom !== "utf8" ? "gb" : "utf8";
    const bytes = outputBom === "le" ? [0xff, 0xfe] : outputBom === "be" ? [0xfe, 0xff]
      : outputBom === "gb" ? [0x84, 0x31, 0x95, 0x33] : [0xef, 0xbb, 0xbf];
    for (const byte of bytes) await writer.put(byte);
    if (options.verbose) await diagnostic(`Writing ${encodingLabels[outputBom]} BOM.`);
  }
  const table = options.codePage === undefined || bom !== "bytes" ? undefined
    : (direction === "dos2unix" ? dos2unixIso : unix2dosIso)[options.codePage];
  if (options.verbose && options.codePage !== undefined && !wide) await diagnostic(`using code page ${options.codePage}.`);
  const byte = input.byte;
  let pushed = -1;
  let incomplete = false;
  const unit = (): number | Promise<number> => {
    if (pushed !== -1) { const value = pushed; pushed = -1; return value; }
    const lead = byte();
    if (typeof lead === "number") {
      if (lead === -1 || !wide) return lead;
      const trail = byte();
      if (typeof trail === "number") {
        if (trail === -1) { incomplete = true; return -1; }
        return bom === "le" ? lead + trail * 256 : lead * 256 + trail;
      }
      return trail.then(t => {
        if (t === -1) { incomplete = true; return -1; }
        return bom === "le" ? lead + t * 256 : lead * 256 + t;
      });
    }
    return lead.then(async l => {
      if (l === -1 || !wide) return l;
      const trail = await byte();
      if (trail === -1) { incomplete = true; return -1; }
      return bom === "le" ? l + trail * 256 : l * 256 + trail;
    });
  };
  let line = 1;
  const result: { kind: ConversionResult["kind"] } = { kind: "ok" };
  const put = (value: number): boolean | Promise<boolean> => {
    if (!wide) {
      const p = writer.put(value >= 128 && table ? table[value - 128]! : options.sevenBit && bom === "bytes" && value >= 128 ? 32 : value);
      return p ? p.then(() => true) : true;
    }
    return putWide(value);
  };
  const putWide = async (value: number): Promise<boolean> => {
    if (options.keepUtf16) {
      await writer.put(bom === "le" ? value & 255 : value >> 8);
      await writer.put(bom === "le" ? value >> 8 : value & 255);
      return true;
    }
    if (high >= 0xd800 && high < 0xdc00 && (value < 0xdc00 || value >= 0xe000)) {
      if (!options.quiet) await diagnostic("error: Invalid surrogate pair. Missing low surrogate."); result.kind = "unicode"; return false;
    }
    if (value >= 0xd800 && value < 0xdc00) { high = value; return true; }
    if (value >= 0xdc00 && value < 0xe000) {
      if (!(high >= 0xd800 && high < 0xdc00)) {
        if (!options.quiet) await diagnostic("error: Invalid surrogate pair. Missing high surrogate."); result.kind = "unicode"; return false;
      }
      value = 0x10000 + (high & 1023) * 1024 + (value & 1023); high = 1;
    }
    if (!utf8) {
      let bytes: Uint8Array | undefined;
      if (encoder) {
        try { bytes = encoder.encode(String.fromCodePoint(value)); }
        catch (error) { if (!(error instanceof TypeError)) throw error; }
      } else if (value <= (latin1 ? 255 : 127)) bytes = Uint8Array.of(value);
      if (!bytes) {
        if (!options.quiet) await diagnostic("Invalid or incomplete multibyte or wide character");
        result.kind = "unicode"; return false;
      }
      for (const byte of bytes) await writer.put(byte);
      return true;
    }
    if (value < 128) await writer.put(value);
    else if (value < 2048) { await writer.put(0xc0 | value >> 6); await writer.put(0x80 | value & 63); }
    else if (value < 65536) { await writer.put(0xe0 | value >> 12); await writer.put(0x80 | value >> 6 & 63); await writer.put(0x80 | value & 63); }
    else { await writer.put(0xf0 | value >> 18); await writer.put(0x80 | value >> 12 & 63); await writer.put(0x80 | value >> 6 & 63); await writer.put(0x80 | value & 63); }
    return true;
  };
  let previous = 0;
  let last = -1, converted = 0;
  for (;;) {
    const u = unit();
    const current = typeof u === "number" ? u : await u;
    if (current === -1) break;
    last = current;
    if (!options.force && current < 32 && current !== 9 && current !== 10 && current !== 12 && current !== 13) {
      result.kind = "binary";
      if (!options.quiet) await diagnostic(`Binary symbol 0x${current.toString(16).toUpperCase().padStart(wide ? 4 : 2, "0")} found at line ${line}`);
      break;
    }
    if (options.mac) {
      let value = current;
      if (current === 13) {
        const next = unit();
        pushed = typeof next === "number" ? next : await next;
        if (pushed !== 10) {
          line++;
          if (direction === "dos2unix") { value = 10; last = 10; converted++; }
        }
      } else if (current === 10) {
        line++;
        if (direction === "unix2dos" && previous !== 13) { value = 13; converted++; }
      }
      const ok = put(value);
      if (!(typeof ok === "boolean" ? ok : await ok)) break;
      if (options.newline && value !== current) {
        const extra = put(value);
        if (!(typeof extra === "boolean" ? extra : await extra)) break;
      }
      previous = current;
    } else if (direction === "dos2unix") {
      if (current === 13) {
        const u2 = unit();
        pushed = typeof u2 === "number" ? u2 : await u2;
        if (pushed !== 10) { const ok = put(13); if (!(typeof ok === "boolean" ? ok : await ok)) break; }
        else { converted++; last = 10; if (options.newline) { const ok = put(10); if (!(typeof ok === "boolean" ? ok : await ok)) break; } }
      } else {
        const ok = put(current);
        if (!(typeof ok === "boolean" ? ok : await ok)) break;
        if (current === 10) line++;
      }
    } else {
      if (current === 10 && previous !== 13) { converted++; const ok = put(13); if (!(typeof ok === "boolean" ? ok : await ok)) break; }
      const ok = put(current);
      if (!(typeof ok === "boolean" ? ok : await ok)) break;
      if (current === 10) line++;
      if (options.newline && current === 10 && previous !== 13) {
        const ok1 = put(13);
        if (!(typeof ok1 === "boolean" ? ok1 : await ok1)) break;
        const ok2 = put(10);
        if (!(typeof ok2 === "boolean" ? ok2 : await ok2)) break;
      }
      previous = current;
    }
  }
  if (result.kind === "ok" && incomplete) {
    if (!options.quiet) await diagnostic("Invalid or incomplete multibyte or wide character");
    result.kind = "unicode";
  }
  if (result.kind === "ok" && high >= 0xd800 && high < 0xdc00) {
    if (!options.quiet) await diagnostic("error: Invalid surrogate pair. Missing low surrogate.");
    result.kind = "unicode";
  }
  if (result.kind === "ok" && options.addEol && last !== -1 && last !== 10 && !(options.mac && last === 13)) {
    if (options.verbose) await diagnostic("Added line break to last line.");
    if (direction === "unix2dos") await put(13);
    if (direction === "dos2unix" || !options.mac) await put(10);
  }
  if (result.kind === "ok" && options.verbose) await diagnostic(`Converted ${converted} out of ${line - 1} line breaks.`);
  if (stdio || result.kind === "ok") await writer.flush();
  if (!options.quiet) {
    if (result.kind === "binary") await diagnostic(`Skipping binary file ${name}`);
    if (result.kind === "unicode") await diagnostic(`Skipping UTF-16 file ${name}, an UTF-16 conversion error occurred on line ${line}.`);
  }
  return { kind: result.kind, encoding };
}
