import { evaluateFunctionArguments } from "./arguments.js";
import { regexExtract, regexReplace, regexTest } from "./perl-sed.js";
import { arrayToText } from "./array-to-text.js";
import { valueToText } from "./value-to-text.js";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { isUnicodePrintable } from "./unicode.js";
import { SsconvertError } from "../../contracts.js";
import { byteTextLength, readByteTextCharacter, sliceByteText } from "../../encoding/byte-text.js";
import { byteStringValue, joinByteText } from "@poe-code/spreadsheet-ast/byte-value";
import { caseByteText } from "./byte-case.js";
import { trimByteText } from "./byte-trim.js";
import { properByteText } from "./byte-proper.js";
import { findByteText } from "./byte-find.js";
import { searchByteText } from "./byte-search.js";
import { sliceBytes } from "./byte-slice.js";
import { replaceByteText } from "./byte-replaceb.js";
import { substituteByteText } from "./byte-substitute.js";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import { blank, error, numericResult, numericText, rendered } from "../values.js";
import { admitMatrix, asBoolean, bool, boundedText, byteTextArg, collect, numberArg, scalarArg, str, textArg, unsupported } from "./common.js";
import type { FunctionHost, FunctionImplementation, SpecialForm, Value } from "./types.js";
import { fixedNumber, formatText } from "../../formatting/number-format.js";
import { canonicalTextPattern, formattingLocale } from "../../formatting/locale.js";

// Windows Excel retains the control characters in the five undefined CP1252 slots.
const cp1252 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
const katakana = "。「」、・ヲァィゥェォャュョッーアイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン゛゜";
const fullSpecial: Readonly<Record<string, string>> = { '"': "”", "'": "’", "\\": "￥", "`": "‘" };
const halfSpecial: Readonly<Record<string, string>> = { "―": "ｰ", "‘": "`", "’": "'", "”": '"', "￥": "\\" };
const byteLength = (s: string) => new TextEncoder().encode(s).length;
function sliceText(name: string, args: readonly (Value | undefined)[], host: FunctionHost): CellValue {
  const bytes = name.endsWith("B");
  const middle = name.startsWith("MID"), right = name.startsWith("RIGHT");
  const count = numberArg(args, middle ? 2 : 1, host, 1), start = numberArg(args, 1, host, 1);
  if (count < 0 || middle && start < 1) return error("#VALUE!");
  if (!bytes) {
    const result = sliceByteText(byteTextArg(args, 0, host), middle ? "mid" : right ? "right" : "left", start, count, host.tick);
    return result === undefined ? error("#VALUE!") : byteStringValue(result, host.tick, host.context.limits.outputBytes);
  }
  return sliceBytes(byteTextArg(args, 0, host), middle ? "mid" : right ? "right" : "left", start, count, host.context.limits.outputBytes, host.tick);
}
function search(name: string, args: readonly (Value | undefined)[], host: FunctionHost): CellValue {
  const start = numberArg(args, 2, host, 1), bytes = name.endsWith("B");
  const needle = byteTextArg(args, 0, host), source = byteTextArg(args, 1, host);
  if (name.startsWith("EXCEL.") && needle.length === 0) {
    // Excel FIND permits an empty match just past the text; SEARCH does not.
    const initial = Math.trunc(start), maximum = byteTextLength(source, host.tick) + (name === "EXCEL.FIND" ? 1 : 0);
    return initial >= 1 && initial <= maximum ? numericResult(initial) : error("#VALUE!");
  }
  if (name.startsWith("FIND") || name === "EXCEL.FIND") {
    const found = findByteText(needle, source, start, bytes, host.tick);
    return found === undefined ? error("#VALUE!") : numericResult(found);
  }
  const found = searchByteText(needle, source, start, bytes, host.tick);
  return found === undefined ? error("#VALUE!") : numericResult(found);
}
function width(name: string, source: string, host: FunctionHost): CellValue {
  const chars = Array.from(source); let result = "";
  for (let i = 0; i < chars.length; i++) {
    host.tick(); const c = chars[i]!, point = c.codePointAt(0)!;
    if (name === "JIS") {
      let mapped = fullSpecial[c] ?? (point >= 0xff61 && point <= 0xff9f ? katakana[point - 0xff61]! : point >= 33 && point <= 126 ? String.fromCodePoint(point + 0xfee0) : c);
      const next = chars[i + 1];
      if ((point >= 0xff76 && point <= 0xff84 || point >= 0xff8a && point <= 0xff8e) && next === "ﾞ") mapped = (mapped + "\u3099").normalize("NFC");
      if (point >= 0xff8a && point <= 0xff8e && next === "ﾟ") mapped = (mapped + "\u309a").normalize("NFC");
      // The released JIS loop retains the following spacing mark.
      result += mapped;
    } else {
      const direct = katakana.indexOf(c);
      if (halfSpecial[c]) result += halfSpecial[c];
      else if (direct >= 0) result += String.fromCodePoint(0xff61 + direct);
      else if (point >= 0xff01 && point <= 0xff5e) result += String.fromCodePoint(point - 0xfee0);
      else {
        const parts = Array.from(c.normalize("NFD")), base = katakana.indexOf(parts[0]!);
        result += base >= 0 && parts.length === 2 && ["\u3099", "\u309a"].includes(parts[1]!)
          ? String.fromCodePoint(0xff61 + base) + (parts[1] === "\u3099" ? "ﾞ" : "ﾟ") : c;
      }
    }
  }
  return boundedText(result, host);
}
// Recognize numeric and English month-name dates, clock and elapsed times.
function temporalNumber(source: string, host: Pick<FunctionHost, "context" | "book" | "tick" | "dialect">, dateAllowed: boolean | "date" = true): number | undefined {
  const digitString = (text: string) => !!text && Array.from(text).every(c => { host.tick(); return c >= "0" && c <= "9"; });
  let text = source.trim(), sign = 1;
  // Each date separator is independent in re_yyyymmdd3/re_mmddyyyy. Scan
  // the date prefix so a trailing clock uses format_match_time rules.
  const parts: string[] = []; let position = 0, namedSeparator = false;
  for (let index = 0; index < 3; index++) {
    const start = position;
    while (position < text.length) {
      host.tick(); const c = text[position]!;
      if (!(c >= "0" && c <= "9" || c >= "A" && c <= "Z" || c >= "a" && c <= "z")) break;
      position++;
    }
    parts.push(text.slice(start, position));
    if (index === 2) break;
    const separator = text[position] ?? "\0";
    if ("-/.,".includes(separator)) position++;
    else if (separator !== " ") break;
    if (separator === "," || separator === " ") namedSeparator = true;
    while (text[position] === " ") { host.tick(); position++; }
  }
  if (dateAllowed && parts.length === 3) {
    const yearFirst = parts[0]!.length === 4 && digitString(parts[0]!);
    const yearText = parts[yearFirst ? 0 : 2]!;
    let year = Number(yearText);
    const monthIndex = yearFirst || !digitString(parts[1]!) ? 1 : 0;
    const monthText = parts[monthIndex]!, dayText = parts[yearFirst ? 2 : 1 - monthIndex]!;
    const monthName = monthText.toLowerCase();
    const namedMonth = formattingLocale("C").months.findIndex(name => name.toLowerCase() === monthName || name.slice(0, 3).toLowerCase() === monthName) + 1;
    if (!digitString(yearText) || !digitString(dayText) || (!namedMonth && (namedSeparator || !digitString(monthText) || monthText.length > 2))) return undefined;
    const month = namedMonth || Number(monthText), day = Number(dayText);
    if (yearFirst && year < 1582) return undefined;
    if (year <= 29) year += 2000;
    else if (year <= 99) year += 1900;
    if (year < 1582 || year > 9999 || yearText.length > 4 || dayText.length > 2) return undefined;
    const use1904 = host.book.dateSystem === "1904";
    let serial: number;
    // Excel's 1900 calendar includes a fictitious leap day outside Gregorian dates.
    if (!use1904 && host.dialect !== "calc" && year === 1900 && month === 2 && day === 29) serial = 60;
    else {
      const date = new Date(Date.UTC(year, month - 1, day));
      if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
      serial = (date.getTime() - Date.UTC(use1904 ? 1904 : 1899, use1904 ? 0 : 11, use1904 ? 1 : 31)) / 86400000;
      if (!use1904 && (host.dialect === "calc" || serial >= 60)) serial++;
    }
    const rest = text.slice(position).trim();
    if (rest) {
      // A date suffix is a time, never another date or a plain number.
      const time = temporalNumber(rest, host, false); if (time === undefined) return undefined;
      serial += time;
    }
    return serial;
  }
  if (dateAllowed === "date") return undefined;
  const meridiem = text.toLowerCase().endsWith("am") ? "am" : text.toLowerCase().endsWith("pm") ? "pm" : undefined;
  if (!dateAllowed && ["-", "+", "−"].some(prefix => text.startsWith(prefix))) return undefined;
  if (meridiem) text = text.slice(0, -2).trim();
  else if (text.startsWith("-") || text.startsWith("+") || text.startsWith("−")) { sign = text.startsWith("+") ? 1 : -1; text = text.slice(1); }
  const timeParts = text.split(":");
  const fractional = timeParts.at(-1)!.includes(".");
  if (meridiem && fractional && timeParts.length < 3) return undefined;
  const clockDigits = text.split(".")[0]!;
  const compact = !dateAllowed && !meridiem && timeParts.length === 1 && [4, 6].includes(clockDigits.length) && digitString(clockDigits);
  if (compact) timeParts.splice(0, 1, text.slice(0, 2), ...(clockDigits.length === 6 ? [text.slice(2, 4), text.slice(4)] : [text.slice(2)]));
  if (timeParts.length > 3 || timeParts.length < 2 && !meridiem && !fractional) return undefined;
  if (!timeParts.every((part, index) => {
    if (index !== timeParts.length - 1 || !fractional) return digitString(part);
    const digits = part.split(".");
    return digits.length === 2 && digitString(digits[0]!) && (digits[1] === "" || digitString(digits[1]!));
  })) return undefined;
  const values = timeParts.map(Number);
  let hour = 0, minute = 0, second = 0;
  if (timeParts.length === 3) [hour, minute, second] = values as [number, number, number];
  else if (timeParts.length === 1 && fractional && !meridiem) second = values[0]!;
  else if (fractional && !meridiem) [minute, second] = values as [number, number];
  else { hour = values[0]!; minute = values[1] ?? 0; }
  if (meridiem) { if (hour < 1 || hour > 12) return undefined; hour = hour % 12 + (meridiem === "pm" ? 12 : 0); }
  // Excel accepts second 60; the arithmetic below carries it into the next minute.
  if (minute < 0 || minute >= 60 && !(fractional && timeParts.length === 2) || second < 0 || second > 60 || !Number.isFinite(hour)) return undefined;
  if (!dateAllowed && (hour >= 24 || minute >= 60)) return undefined;
  return sign * (hour * 3600 + minute * 60 + second) / 86400;
}
export function matchNumber(source: string, host: Pick<FunctionHost, "context" | "book" | "tick" | "dialect">, separator?: string, grouping?: string, allowTemporal: boolean | "date" = true): number | boolean | undefined {
  if (!["C", "C.UTF-8", "C.utf8", "en_US", "en_US.UTF-8", "de_DE", "de_DE.UTF-8", "de_DE.utf8"].includes(host.context.environment.locale)) unsupported("uncaptured number locale");
  const locale = formattingLocale(host.context.environment.locale);
  separator ??= locale.decimal;
  // format_match_simple recognizes booleans without trimming whitespace.
  const boolean = asBoolean(str(source));
  if (boolean !== undefined) return boolean;
  if (source.toUpperCase() === locale.trueText) return true;
  if (source.toUpperCase() === locale.falseText) return false;
  let text = source.trim(), sign = 1;
  if (text.startsWith("(") && text.endsWith(")")) { sign = -1; text = text.slice(1, -1).trim(); }
  if (text.startsWith("$")) text = text.slice(1).trim();
  grouping ??= locale.thousand;
  const parts = text.split(separator);
  if (parts.length > 2) return allowTemporal && locale.decimal === "." ? temporalNumber(source, host, allowTemporal) : undefined;
  const integral = parts[0]!.split(grouping);
  if (integral.length > 1 && (integral[0]!.length > 4 || integral.slice(1).some(part => part.length !== 3)))
    return allowTemporal && locale.decimal === "." ? temporalNumber(source, host, allowTemporal) : undefined;
  text = integral.join("") + (parts.length === 2 ? "." + parts[1] : "");
  const n = numericText(text);
  if (n !== undefined) return n * sign;
  return allowTemporal && locale.decimal === "." ? temporalNumber(source, host, allowTemporal) : undefined;
}
interface DelimiterMatch { readonly start: number; readonly end: number; readonly row: boolean }
function delimiterMatches(source: string, columns: Value, rows: Value | undefined, insensitive: boolean, host: FunctionHost): DelimiterMatch[] {
  const candidates: DelimiterMatch[] = [];
  let haystack = "";
  for (const c of source) { host.tick(); haystack += insensitive ? foldSheetName(c) : c; }
  const offsets = new Map<number, number>(); let characterOffset = 0, byteOffset = 0;
  offsets.set(0, 0);
  for (const c of haystack) { host.tick(); characterOffset += c.length; byteOffset += byteLength(c); offsets.set(characterOffset, byteOffset); }
  for (const [value, row] of [[columns, false], [rows, true]] as const) {
    if (!value) continue;
    for (const cell of collect(value, host).reverse()) {
      const text = rendered(cell); if (!text) continue;
      let needle = "";
      for (const c of text) { host.tick(); needle += insensitive ? foldSheetName(c) : c; }
      let from = 0;
      while (from <= haystack.length) {
        host.tick(); const start = haystack.indexOf(needle, from); if (start < 0) break;
        if (candidates.length >= host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert delimiter limit exceeded");
        const byteStart = offsets.get(start)!;
        candidates.push({ start: byteStart, end: byteStart + byteLength(text), row }); from = start + needle.length;
      }
    }
  }
  candidates.sort((a, b) => { host.tick(); return a.start - b.start; });
  const matches: DelimiterMatch[] = []; let last = 0;
  for (const match of candidates) { host.tick(); if (match.start >= last) { matches.push(match); last = match.end; } }
  return matches;
}

function delimiterSlice(source: string, start: number, end: number | undefined, host: FunctionHost): string {
  let bytes = 0, offset = 0, first: number | undefined, last: number | undefined;
  for (const c of source) {
    host.tick();
    if (bytes === start) first = offset;
    if (bytes === end) last = offset;
    bytes += byteLength(c); offset += c.length;
  }
  if (bytes === start) first = offset;
  if (end === undefined || end >= bytes) last = offset;
  // Upstream can slice within a UTF-8 character after folding changes byte widths.
  // The workbook string model cannot preserve invalid UTF-8 bytes.
  if (first === undefined || last === undefined) unsupported("delimiter UTF-8 boundary");
  return source.slice(first, last);
}

export const textFunctions: Readonly<Record<string, FunctionImplementation>> = {
  REGEXREPLACE: regexReplace,
  REGEXEXTRACT: regexExtract,
  REGEXTEST: regexTest,
  ...Object.fromEntries(["LEFT", "LEFTB", "MID", "MIDB", "RIGHT", "RIGHTB"].map(name => [name, ((args, host) => sliceText(name, args, host)) satisfies FunctionImplementation])),
  ...Object.fromEntries(["FIND", "FINDB", "SEARCH", "SEARCHB", "EXCEL.FIND", "EXCEL.SEARCH"].map(name => [name, ((args, host) => search(name, args, host)) satisfies FunctionImplementation])),
  ...Object.fromEntries(["ASC", "JIS"].map(name => [name, ((args, host) => width(name, textArg(args, 0, host), host)) satisfies FunctionImplementation])),
  CHAR: (args, host) => {
    const n = numberArg(args, 0, host), point = Math.trunc(n), mapped = point >= 128 && point < 160 ? cp1252[point - 128] : point;
    return n >= 1 && n < 256 && mapped ? str(String.fromCodePoint(mapped)) : error("#VALUE!");
  },
  UNICHAR: (args, host) => { const n = numberArg(args, 0, host), point = Math.trunc(n); return n >= 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? str(point === 0 ? "" : String.fromCodePoint(point)) : error("#VALUE!"); },
  CODE: (args, host) => {
    const bytes = sliceByteText(byteTextArg(args, 0, host), "left", 1, 1, host.tick)!;
    let point: number | undefined;
    try { point = new TextDecoder("UTF-8", { fatal: true, ignoreBOM: true }).decode(bytes).codePointAt(0); }
    catch (caught) { if (!(caught instanceof TypeError)) throw caught; return error("#VALUE!"); }
    if (point === undefined) return error("#VALUE!");
    const mapped = cp1252.indexOf(point);
    return point < 128 || point >= 160 && point < 256 ? numericResult(point) : mapped >= 0 ? numericResult(mapped + 128) : error("#VALUE!");
  },
  UNICODE: (args, host) => {
    const bytes = byteTextArg(args, 0, host);
    return bytes.length === 0 ? error("#VALUE!") : numericResult(readByteTextCharacter(bytes, 0, host.tick).point | 0);
  },
  LEN: (args, host) => numericResult(byteTextLength(byteTextArg(args, 0, host), host.tick)),
  LENB: (args, host) => numericResult(byteTextArg(args, 0, host).length),
  "EXCEL.LOWER": (args, host) => byteStringValue(caseByteText(byteTextArg(args, 0, host), false, host.context.limits.outputBytes, host.tick, true), host.tick, host.context.limits.outputBytes),
  "EXCEL.UPPER": (args, host) => byteStringValue(caseByteText(byteTextArg(args, 0, host), true, host.context.limits.outputBytes, host.tick, true), host.tick, host.context.limits.outputBytes),
  LOWER: (args, host) => byteStringValue(caseByteText(byteTextArg(args, 0, host), false, host.context.limits.outputBytes, host.tick), host.tick, host.context.limits.outputBytes),
  UPPER: (args, host) => byteStringValue(caseByteText(byteTextArg(args, 0, host), true, host.context.limits.outputBytes, host.tick), host.tick, host.context.limits.outputBytes),
  EXACT: (args, host) => {
    const exactText = (index: number) => {
      const value = scalarArg(args, index, host);
      if (value.kind !== "number") return byteTextArg([value], 0, host);
      // Excel compares numeric text at 15 significant digits, leaving stored values intact.
      const decimal = value.value.toPrecision(15), rounded = Number(decimal);
      // The rounded decimal can exceed binary64's range; keep its finite text.
      const text = Number.isFinite(rounded) ? rendered({ kind: "number", value: rounded }) : decimal.toUpperCase();
      return byteTextArg([str(text)], 0, host);
    };
    const left = exactText(0), right = exactText(1);
    let position = 0;
    // Gnumeric compares the original byte prefix before canonical normalization.
    while (position < left.length && position < right.length && left[position] === right[position]) { host.tick(); position++; }
    if (position === left.length || position === right.length) return bool(left.length === right.length);
    if (left[position]! < 128 && right[position]! < 128) return bool(false);
    const normalize = (bytes: Uint8Array): number[] | null => {
      const points: number[] = [];
      let text = "", terminated = false;
      const flush = () => {
        for (const character of text.normalize("NFD")) { host.tick(); points.push(character.codePointAt(0)!); }
        text = "";
      };
      for (let index = 0; index < bytes.length;) {
        const { point, next } = readByteTextCharacter(bytes, index, host.tick);
        index = next;
        if (point === 0xffffffff) return null;
        // GLib admits historical forms. A decoded zero ends its normalized
        // C-string result, but the complete source must still be validated.
        if (terminated) continue;
        if (point === 0) { flush(); terminated = true; }
        else if (point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)) text += String.fromCodePoint(point);
        else { flush(); host.tick(); points.push(point); }
      }
      flush();
      return points;
    };
    const a = normalize(left), b = normalize(right);
    // GLib returns NULL for invalid chunks; two NULL results compare equal.
    if (a === null || b === null) return bool(a === b);
    return bool(a.length === b.length && a.every((point, index) => { host.tick(); return point === b[index]; }));
  },
  ENCODEURL: (args, host) => {
    const value = scalarArg(args, 0, host);
    let source = textArg([value], 0, host);
    if (value.kind === "number") {
      // Excel coerces numbers at 15 significant digits, with decimal text for
      // small fractions. Leave literal strings and stored numbers untouched.
      const decimal = value.value.toPrecision(15), rounded = Number(decimal);
      source = Math.abs(rounded) >= 1e-9 && Math.abs(rounded) < 1e-4
        ? rounded.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 15 })
        : Number.isFinite(rounded) ? rendered({ kind: "number", value: rounded }) : decimal.toUpperCase();
    }
    let result = "";
    for (const byte of new TextEncoder().encode(source)) {
      host.tick(); const c = String.fromCharCode(byte);
      result += byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 || byte >= 48 && byte <= 57 || "-._~".includes(c) ? c : "%" + byte.toString(16).toUpperCase().padStart(2, "0");
      if (result.length > 32767) return error("#VALUE!");
    }
    return boundedText(result, host);
  },
  CLEAN: (args, host) => {
    const source = byteTextArg(args, 0, host);
    let result = "", size = 0;
    for (let position = 0; position < source.length && source[position] !== 0;) {
      host.tick();
      const { point, next } = readByteTextCharacter(source, position, host.tick);
      position = next;
      if (!isUnicodePrintable(point)) continue;
      size += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
      if (size > host.context.limits.outputBytes)
        throw new SsconvertError("resource-limit", "ssconvert calculation text limit exceeded");
      result += String.fromCodePoint(point);
    }
    return str(result);
  },
  PROPER: (args, host) => byteStringValue(properByteText(byteTextArg(args, 0, host), host.context.limits.outputBytes, host.tick), host.tick, host.context.limits.outputBytes),
  TRIM: (args, host) => byteStringValue(trimByteText(byteTextArg(args, 0, host), host.context.limits.outputBytes, host.tick), host.tick, host.context.limits.outputBytes),
  REPT: (args, host) => {
    const source = byteTextArg(args, 0, host), count = numberArg(args, 1, host), length = source.length;
    if (count < 0) return error("#VALUE!");
    if (!length || count < 1) return str("");
    if (count >= Math.trunc(2147483647 / length)) return error("#VALUE!");
    // Excel caps REPT results by characters, independently of the byte budget.
    if (byteTextLength(source, host.tick) * Math.trunc(count) > 32767) return error("#VALUE!");
    const size = length * Math.trunc(count);
    if (size > host.context.limits.outputBytes) throw new SsconvertError("resource-limit", "ssconvert calculation text limit exceeded");
    const result = new Uint8Array(size);
    for (let offset = 0; offset < size;) for (const byte of source) { host.tick(); result[offset++] = byte; }
    return byteStringValue(result, host.tick, host.context.limits.outputBytes);
  },
  ...Object.fromEntries(["REPLACE", "REPLACEB"].map(name => [name, ((args, host) => {
    const start = numberArg(args, 1, host), count = numberArg(args, 2, host);
    if (start < 1 || count < 0) return error("#VALUE!");
    if (name === "REPLACE") {
      const source = byteTextArg(args, 0, host), replacement = byteTextArg(args, 3, host);
      const length = byteTextLength(source, host.tick), before = Math.trunc(Math.min(length, start - 1));
      const removed = Math.trunc(Math.min(length - before, count));
      let from = 0, to = 0;
      for (let index = 0; index < before; index++) { host.tick(); from = readByteTextCharacter(source, from, host.tick).next; }
      to = from;
      for (let index = 0; index < removed; index++) { host.tick(); to = readByteTextCharacter(source, to, host.tick).next; }
      return joinByteText([source.subarray(0, from), replacement, source.subarray(to)], new Uint8Array(), host.context.limits.outputBytes, host.tick);
    }
    return replaceByteText(byteTextArg(args, 0, host), byteTextArg(args, 3, host), start, count, host.context.limits.outputBytes, host.tick);
  }) satisfies FunctionImplementation])),
  ...Object.fromEntries(["SUBSTITUTE", "EXCEL.SUBSTITUTE"].map(name => [name, ((args, host) => {
    if (name === "EXCEL.SUBSTITUTE" && scalarArg(args, 3, host).kind === "boolean") return error("#VALUE!");
    const source = byteTextArg(args, 0, host), search = byteTextArg(args, 1, host), replacement = byteTextArg(args, 2, host);
    const count = numberArg(args, 3, host, 0);
    // Excel treats an explicit empty instance as zero, but an absent instance replaces all.
    if ((name === "EXCEL.SUBSTITUTE" ? args.length > 3 : args[3] !== undefined) && count <= 0) return error("#VALUE!");
    const instance = Math.trunc(Math.min(2147483647, count));
    return byteStringValue(substituteByteText(source, search, replacement, instance, host.context.limits.outputBytes, host.tick), host.tick, host.context.limits.outputBytes);
  }) satisfies FunctionImplementation])),
  T: (args, host) => { const value = scalarArg(args, 0, host); return value.kind === "string" || value.kind === "byte-string" ? value : str(""); },
  VALUE: (args, host) => {
    const value = scalarArg(args, 0, host);
    if (value.kind === "blank") return numericResult(0);
    if (value.kind === "boolean") return error("#VALUE!");
    if (value.kind === "number") return value;
    const n = matchNumber(rendered(value), host);
    return n === undefined ? error("#VALUE!") : typeof n === "boolean" ? bool(n) : numericResult(n);
  },
  VALUETOTEXT: valueToText,
  NUMBERVALUE: (args, host) => {
    const locale = formattingLocale(host.context.environment.locale);
    const [separator] = args[1] === undefined ? locale.decimal : textArg(args, 1, host);
    const [grouping] = args[2] === undefined ? locale.thousand : textArg(args, 2, host);
    if (separator === undefined || grouping === undefined || separator === grouping) return error("#VALUE!");
    const value = scalarArg(args, 0, host); if (value.kind === "number" || value.kind === "boolean") return value;
    const text = rendered(value).trimStart();
    if (text.length === 0) return numericResult(0);
    // Excel ignores spaces, tabs, line feeds and grouping before the decimal separator.
    let source = "", decimalSeen = false;
    for (const c of text) {
      host.tick();
      if (c === " " || c === "\t" || c === "\n") continue;
      if (c === separator) decimalSeen = true;
      if (c === grouping) {
        if (decimalSeen) return error("#VALUE!");
        continue;
      }
      source += c;
    }
    source = source.trimEnd();
    let end = source.length;
    while (source[end - 1] === "%") { host.tick(); end--; }
    const percentCount = source.length - end;
    source = source.slice(0, end);
    if (source.includes("%")) return error("#VALUE!");
    if (percentCount && source === "") return numericResult(0);
    // Explicit numeric separators must not fall back to calendar or locale parsing.
    let n = matchNumber(source, host, separator, grouping, false);
    if (n === undefined) return error("#VALUE!");
    if (typeof n === "boolean") return percentCount ? error("#VALUE!") : bool(n);
    for (let i = 0; i < percentCount; i++) { host.tick(); n /= 100; }
    return numericResult(n);
  },
  ...Object.fromEntries(["FIXED", "DOLLAR"].map(name => [name, ((args, host) => {
    const n = numberArg(args, 0, host), decimals = Math.trunc(numberArg(args, 1, host, 2));
    if (decimals >= 128) return error("#VALUE!");
    if (!["C", "C.UTF-8", "C.utf8", "en_US", "en_US.UTF-8"].includes(host.context.environment.locale)) unsupported("uncaptured currency/number locale");
    const text = fixedNumber(n, decimals, name === "DOLLAR" || !asBoolean(scalarArg(args, 2, host)));
    return boundedText(name === "DOLLAR" ? text.startsWith("-") ? "($" + text.slice(1) + ")" : "$" + text : text, host);
  }) satisfies FunctionImplementation])),
  TEXT: (args, host) => {
    let value = scalarArg(args, 0, host);
    if (value.kind === "string") {
      const matched = matchNumber(value.value, host);
      if (matched !== undefined) value = typeof matched === "boolean" ? bool(matched) : numericResult(matched);
    }
    const locale = formattingLocale(host.context.environment.locale);
    const pattern = canonicalTextPattern(textArg(args, 1, host), locale);
    if (value.kind === "number" && pattern.toLowerCase() === "general" && host.context.textGeneralNumber)
      return boundedText(host.context.textGeneralNumber(value.value).split(".").join(locale.decimal), host);
    return formatText(value, pattern, {
      book: host.book, context: host.context, tick: host.tick, locale,
      ...(host.dialect === "calc" ? { dialect: host.dialect, rounding: "decimal" } : {})
    });
  },
  TEXTSPLIT: (args, host) => {
    if (!args.slice(1, 3).some(value => value && collect(value, host).some(cell => rendered(cell).length > 0))) return error("#VALUE!");
    const source = textArg(args, 0, host), ignore = asBoolean(scalarArg(args, 3, host)), matches = delimiterMatches(source, args[1]!, args[2], Math.trunc(numberArg(args, 4, host)) === 1, host);
    const rows: CellValue[][] = [[]]; let current = rows[0]!, from = 0;
    for (const match of matches) {
      host.tick(); if (!ignore || match.start > from) current.push(str(delimiterSlice(source, from, match.start, host)));
      if (match.row && (!ignore || current.length)) { current = []; rows.push(current); }
      from = match.end;
    }
    if (!ignore || from < byteLength(source)) current.push(str(delimiterSlice(source, from, undefined, host)));
    if (ignore && !current.length && rows.length > 1) rows.pop();
    const width = Math.max(...rows.map(row => row.length));
    if (!width) return blank;
    if (width * rows.length > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    return admitMatrix(rows.map(row => Array.from({ length: width }, (_, index) => row[index] ?? scalarArg([args[5] ?? error("#N/A")], 0, host))), host);
  }
};
export const textSpecialForms: Readonly<Record<string, SpecialForm>> = {
  // Excel CHAR preserves array arguments even when its caller consumes a value.
  "EXCEL.CHAR": (nodes, host) => evaluateFunctionArguments("f", nodes, {
    ...host, array: true,
    evaluate: (node, reference) => host.evaluate(node, reference, true)
  }, textFunctions.CHAR!),
  ...Object.fromEntries(["TEXTAFTER", "TEXTBEFORE", "EXCEL.TEXTAFTER", "EXCEL.TEXTBEFORE"].map(name => [name, ((nodes, host) => {
    if (nodes.length < 2 || nodes.length > 6) return error("#N/A");
    let fallback: Value | undefined;
    return evaluateFunctionArguments("SA|fff", nodes.slice(0, 5), host, (args, host) => {
      const source = textArg(args, 0, host), occurrence = numberArg(args, 2, host, 1);
      // Excel rounds signed occurrences down; native formulas truncate toward zero.
      const instance = name.startsWith("EXCEL.") ? Math.floor(occurrence) : Math.trunc(occurrence);
      if (!instance) return error("#VALUE!");
      const matchEnd = Math.trunc(numberArg(args, 4, host));
      if (name.startsWith("EXCEL.") && matchEnd !== 0 && matchEnd !== 1) return error("#VALUE!");
      const after = name.endsWith("TEXTAFTER");
      // Excel matches an empty delimiter at the directional boundary, regardless of magnitude.
      if (name.startsWith("EXCEL.")) {
        const delimiters = collect(args[1]!, host);
        if (delimiters.length === 1) {
          const delimiter = rendered(delimiters[0]!);
          if (delimiter === "") return str(after === (instance > 0) ? source : "");
          // Excel validates this boundary only with an explicit occurrence and nonempty text.
          if (source !== "" && nodes[2] && nodes[2].kind !== "omitted" && delimiter.length > source.length)
            return error("#VALUE!");
        }
      }
      const matches = delimiterMatches(source, args[1]!, undefined, Math.trunc(numberArg(args, 3, host)) === 1, host);
      const selected = matches[instance > 0 ? instance - 1 : matches.length + instance];
      if (selected) return str(after ? delimiterSlice(source, selected.end, undefined, host) : delimiterSlice(source, 0, selected.start, host));
      // Excel counts the terminal boundary once; native formulas accept any missing occurrence.
      if (matchEnd === 1 &&
          (!name.startsWith("EXCEL.") || Math.abs(instance) === matches.length + 1))
        return str(after === (instance > 0) ? "" : source);
      return fallback ??= nodes[5] && nodes[5].kind !== "omitted" ? host.evaluate(nodes[5]) : error("#N/A");
    });
  }) satisfies SpecialForm])),
  ARRAYTOTEXT: arrayToText,
  ...Object.fromEntries(["CONCAT", "CONCATENATE", "TEXTJOIN"].map(name => [name, ((args, host) => {
    let separator: Uint8Array = new Uint8Array(), ignore = true, from = 0;
    if (name === "TEXTJOIN") {
      if (args.length < 3) return error("#VALUE!");
      const delimiter = host.scalar(host.evaluate(args[0]!)); if (delimiter.kind === "error") return delimiter; separator = byteTextArg([delimiter], 0, host);
      const value = host.scalar(host.evaluate(args[1]!)); if (value.kind === "error") return value;
      const b = asBoolean(value); if (b === undefined) return error("#VALUE!"); ignore = b; from = 2;
    }
    const parts: Uint8Array[] = []; let size = 0;
    for (const arg of args.slice(from)) {
      const value = host.evaluate(arg, true, false, true);
      const cells = name === "CONCATENATE" && !host.array && value.kind === "range"
        ? [host.scalar(value)] : collect(value, host);
      for (const cell of cells) {
        if (cell.kind === "error") return cell;
        const bytes = byteTextArg([cell], 0, host); if (ignore && !bytes.length) continue;
        size += bytes.length + (parts.length ? separator.length : 0);
        if (size > host.context.limits.outputBytes) throw new SsconvertError("resource-limit", "ssconvert calculation text limit exceeded");
        parts.push(bytes);
      }
    }
    return joinByteText(parts, separator, host.context.limits.outputBytes, host.tick);
  }) satisfies SpecialForm]))
};
