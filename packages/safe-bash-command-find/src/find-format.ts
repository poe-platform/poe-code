import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { DateFormatMemory } from "safe-bash-calendar-engine/time-env/format";
import { formatFindTime } from "./find-time-format.js";
import { findTargetType, writeFindLink } from "./find-format-links.js";
import { FsError, writeBytes, type CommandContext,type FuseStat } from "safe-bash-contracts";
import { shellValueByteLength, shellValueBytes,type ShellValue } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { output,UsageError } from "safe-bash-io-engine/internal";

import { FindAccounts } from "./accounts.js";
import { findType, symbolicMode } from "./find-mode.js";

export interface FindFormatEntry {
  readonly display: string | Uint8Array;
  readonly root: string | Uint8Array;
  readonly relative: string | Uint8Array;
  readonly depth: number;
  readonly stat?: FuseStat;
  readonly type?: FuseStat["type"];
}

interface Directive {
  readonly directive: string;
  readonly width: number;
  readonly precision: number | undefined;
  readonly left: boolean;
  readonly zero: boolean;
  readonly alternate: boolean;
  readonly sign: string;
}
type Part = { readonly start: number; readonly end: number } | Directive | { readonly byte: number };
const controls: Readonly<Record<number, number>> = { 97: 7, 98: 8, 102: 12, 110: 10, 114: 13, 116: 9, 118: 11, 92: 92 };

/** Cooperative formatting and bounded output batches across all matched entries. */
export class FindFormatBudget {
  exitCode = 0;
  private untilYield = 4096;
  private readonly pending: Uint8Array;
  private readonly releases: (() => void)[] = [];
  private used = 0;

  constructor(readonly context: CommandContext, readonly accounts = new FindAccounts(context)) {
    // Pending output, the sink copy, one UTF-16/UTF-8 encoding chunk and views.
    this.reserve(4096 * 2 + 1024 * 5 + 128);
    try { this.pending = new Uint8Array(4096); }
    catch (error) { this[Symbol.dispose](); throw error; }
  }

  reserve(bytes: number): void {
    this.context.signal.throwIfAborted();
    this.context.checkBudget?.();
    const release = this.context.memoryBudget?.reserve(bytes);
    if (release) this.releases.push(release);
  }

  [Symbol.dispose](): void {
    this.accounts[Symbol.dispose]();
    while (this.releases.length) this.releases.pop()!();
  }

  step(count = 1): void | Promise<void> {
    this.context.signal.throwIfAborted();
    this.context.checkBudget?.();
    this.untilYield -= count;
    if (this.untilYield > 0) return;
    this.untilYield = 4096;
    return yieldTurn(this.context.signal);
  }

  async flush(): Promise<void> {
    if (this.used === 0) return;
    const chunk = this.pending.slice(0, this.used);
    this.used = 0;
    await output(this.context, chunk);
    this.context.signal.throwIfAborted();
    this.context.checkBudget?.();
  }

  async write(bytes: Uint8Array): Promise<void> {
    for (let offset = 0; offset < bytes.length;) {
      const length = Math.min(bytes.length - offset, this.pending.length - this.used);
      { const s = this.step(length); if (s) await s; }
      this.pending.set(bytes.subarray(offset, offset + length), this.used);
      this.used += length;
      offset += length;
      if (this.used === this.pending.length) await this.flush();
    }
  }

  async pad(count: number, byte = 32): Promise<void> {
    while (count > 0) {
      const length = Math.min(count, this.pending.length - this.used);
      { const s = this.step(length); if (s) await s; }
      this.pending.fill(byte, this.used, this.used + length);
      this.used += length;
      count -= length;
      if (this.used === this.pending.length) await this.flush();
    }
  }

  async text(text: string, start = 0, finish = text.length, bytes = Infinity): Promise<void> {
    // Bound each encoding allocation independently of the full pathname length.
    for (let offset = start; offset < finish && bytes > 0;) {
      let end = Math.min(finish, offset + 1024);
      if (end < finish && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
      const part = text.slice(offset, end);
      const encoded = encodeBytes(part);
      await this.write(encoded.subarray(0, bytes));
      bytes -= encoded.length;
      offset = end;
    }
  }
}

/** %g over a binary64 ratio, with bounded exact digits and streamed trailing zeros. */
async function sparseness(value: number, part: Directive, budget: FindFormatBudget): Promise<void> {
  let text = "inf", suffix = "", zeros = 0;
  if (Number.isFinite(value)) {
    const precision = Math.max(1, part.precision ?? 6);
    const bits = new DataView(new ArrayBuffer(8));
    bits.setFloat64(0, value);
    const raw = bits.getBigUint64(0);
    const binaryExponent = Number((raw >> 52n) & 2047n);
    const significand = (raw & ((1n << 52n) - 1n)) | (binaryExponent ? 1n << 52n : 0n);
    const power = binaryExponent ? binaryExponent - 1075 : -1074;
    // A double has at most 1074 fractional decimal places. Never size scratch
    // from the requested precision, which can be much larger.
    let digits = (power < 0 ? significand * 5n ** BigInt(-power) : significand << BigInt(power)).toString();
    let exponent = value === 0 ? 0 : digits.length + Math.min(0, power) - 1;
    if (digits.length > precision) {
      const rest = digits.slice(precision);
      let rounded = BigInt(digits.slice(0, precision));
      const halfway = "5" + "0".repeat(rest.length - 1);
      if (rest > halfway || (rest === halfway && rounded % 2n !== 0n)) rounded++;
      digits = rounded.toString();
      if (digits.length > precision) { exponent++; digits = digits.slice(0, precision); }
    }
    while (digits.length > 1 && digits.endsWith("0")) digits = digits.slice(0, -1);
    const scientific = exponent < -4 || exponent >= precision;
    const point = scientific ? 1 : exponent + 1;
    if (point <= 0) text = "0." + "0".repeat(-point) + digits;
    else if (point < digits.length) text = digits.slice(0, point) + "." + digits.slice(point);
    else text = digits + "0".repeat(point - digits.length) + (part.alternate ? "." : "");
    if (part.alternate) zeros = Math.max(0, precision - Math.max(digits.length, point));
    if (scientific) suffix = `e${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  const padding = Math.max(0, part.width - part.sign.length - text.length - zeros - suffix.length);
  const zero = part.zero && !part.left && Number.isFinite(value);
  if (!part.left && !zero) await budget.pad(padding);
  await budget.text(part.sign);
  if (zero) await budget.pad(padding, 48);
  await budget.text(text);
  await budget.pad(zeros, 48);
  await budget.text(suffix);
  if (part.left) await budget.pad(padding);
}

async function field(entry: FindFormatEntry, part: Directive, budget: FindFormatBudget, zone: TimeZone | undefined): Promise<void> {
  const code = part.directive;
  using timeMemory = code.length === 2 ? new DateFormatMemory(budget.context.memoryBudget) : undefined;
  if (code === "l") { await writeFindLink(entry, budget, part.width, part.precision, part.left); return; }
  if (code === "d" || code === "m") {
    const number = code === "m" ? (entry.stat!.mode ?? 0) & 0o7777 : entry.depth;
    const digits = part.precision === 0 && number === 0 ? "" : number.toString(code === "m" ? 8 : 10);
    const sign = code === "d" ? part.sign : "";
    const zeros = Math.max(0, (part.precision ?? 0) - digits.length,
      code === "m" && part.alternate && !digits.startsWith("0") ? 1 : 0);
    const padding = Math.max(0, part.width - sign.length - zeros - digits.length);
    const zero = part.zero && !part.left && part.precision === undefined;
    if (!part.left && !zero) await budget.pad(padding);
    await budget.text(sign);
    await budget.pad(zeros + (zero ? padding : 0), 48);
    await budget.text(digits);
    if (part.left) await budget.pad(padding);
    return;
  }
  let value = timeMemory ? formatFindTime(entry.stat!, code, zone, budget.context, timeMemory) : code === "Y" ? await findTargetType(entry, budget) : code === "P" ? entry.relative : code === "H" ? entry.root
    : code === "s" ? String(entry.stat!.size)
    : code === "M" ? symbolicMode(entry.stat!)
    : code === "y" ? findType(entry.type ?? entry.stat!.type, entry.stat?.mode)
    : entry.display;
  if (code === "F") {
    const type = entry.stat?.filesystemType;
    if (type === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.display === "string" ? { path: entry.display } : {}), message: "filesystem type unavailable" });
    value = type;
  }
  if (code === "U" || code === "G" || code === "u" || code === "g") {
    const field = code === "U" || code === "u" ? "uid" : "gid";
    const id = entry.stat?.[field];
    if (id === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.display === "string" ? { path: entry.display } : {}), message: `${field} unavailable` });
    value = (code === "u" || code === "g" ? (await budget.accounts.load(field === "uid" ? "/etc/passwd" : "/etc/group")).ids.get(id) : undefined) ?? String(id);
  }
  if (code === "i" || code === "D" || code === "n") {
    const field = code === "i" ? "ino" : code === "D" ? "dev" : "nlink";
    const metadata = entry.stat?.[field];
    if (metadata === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.display === "string" ? { path: entry.display } : {}), message: `${field} unavailable` });
    value = String(metadata);
  }
  if (code === "b" || code === "k" || code === "S") {
    const allocated = entry.stat!.allocatedBytes;
    if (allocated === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.display === "string" ? { path: entry.display } : {}), message: "allocatedBytes unavailable" });
    if (code === "S") {
      const size = entry.stat!.size;
      await sparseness(size === 0n ? allocated === 0n ? 1 : Infinity : Number(allocated) / Number(size), part, budget);
      return;
    }
    const unit = code === "b" ? 512n : 1024n;
    value = String((allocated + unit - 1n) / unit);
  }
  let start = 0, finish = value.length;
  if (code === "f" || code === "h") {
    let end = value.length;
    while (end > 1 && (value[end - 1] === "/" || value[end - 1] === 47)) { { const s = budget.step(); if (s) await s; } end--; }
    let slash = end - 1;
    while (slash >= 0 && value[slash] !== "/" && value[slash] !== 47) { { const s = budget.step(); if (s) await s; } slash--; }
    start = code === "f" ? slash + 1 : 0;
    finish = code === "f" ? end : slash === 0 ? 1 : slash;
    // GNU basename keeps one trailing slash after a nonempty final component.
    if (code === "f" && end < value.length && slash < end - 1) finish++;
    if (code === "f" && end === 1 && (value[0] === "/" || value[0] === 47)) start = 0;
    if (code === "h" && slash < 0) { value = "."; finish = 1; }
  }
  const precision = part.precision ?? Infinity;
  let length = Math.min(finish - start, precision);
  if (typeof value === "string" && part.width > 0) {
    // Count encoded bytes cooperatively without copying the whole field.
    length = 0;
    for (let index = start; index < finish && length < Math.min(precision, part.width); index++) {
      { const s = budget.step(); if (s) await s; }
      const code = value.charCodeAt(index);
      if (code < 0x80) length++;
      else if (code < 0x800) length += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < finish && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) { length += 4; index++; }
      else length += 3;
    }
    length = Math.min(length, precision);
  }
  const padding = Math.max(0, part.width - length);
  if (!part.left) await budget.pad(padding);
  if (typeof value === "string") await budget.text(value, start, finish, precision);
  else await budget.write(value.subarray(start, start + length));
  if (part.left) await budget.pad(padding);
}

/** Linear scan in admitted format bytes; no native formatting or regexp engine. */
export async function compileFindFormat(value: ShellValue, budget: FindFormatBudget): Promise<((entry: FindFormatEntry) => Promise<void>) & { readonly needsStat: boolean }> {
  budget.reserve(shellValueByteLength(value) + 128);
  const source = shellValueBytes(value);
  const parts: Part[] = [];
  let needsStat = false;
  let hasSparseness = false;
  let zone: TimeZone | undefined;
  let literal = 0;
  let index = 0;
  const flush = () => {
    if (index > literal) {
      budget.reserve(96); // Part object, array slot and reservation bookkeeping.
      parts.push({ start: literal, end: index });
    }
  };
  while (index < source.length) {
    { const s = budget.step(); if (s) await s; }
    const byte = source[index]!;
    if (byte !== 37 && byte !== 92) { index++; continue; }
    flush();
    const start = index;
    const next = source[++index];
    budget.reserve(160);
    if (byte === 37) {
      if (next === 37) parts.push({ byte: 37 });
      else {
        let left = false, zero = false, alternate = false, sign = "";
        while (index < source.length && "-+ #0".includes(String.fromCharCode(source[index]!))) {
          { const s = budget.step(); if (s) await s; }
          const flag = source[index++]!;
          if (flag === 45) left = true;
          if (flag === 48) zero = true;
          if (flag === 35) alternate = true;
          if (flag === 43) sign = "+";
          if (flag === 32 && !sign) sign = " ";
        }
        const bound = async () => {
          let value = 0;
          while (index < source.length && source[index]! >= 48 && source[index]! <= 57) {
            { const s = budget.step(); if (s) await s; }
            value = value * 10 + source[index++]! - 48;
            if (value > 2147483647) throw new UsageError("printf width or precision exceeds 2147483647");
          }
          return value;
        };
        const width = await bound();
        let precision: number | undefined;
        if (source[index] === 46) { index++; precision = await bound(); }
        let directive = String.fromCharCode(source[index] ?? 0);
        if ("ACTB".includes(directive)) {
          const selector = source[++index];
          if (selector === undefined || !"@+aAbBcCdDeFgGhHIjklmMnNpPrRsStTuUVwWxXyYzZ".includes(String.fromCharCode(selector))) {
            throw new UsageError("unsupported printf time selector");
          }
          if (selector !== 64 && !zone) {
            const tz = budget.context.env.TZ ?? "UTC";
            budget.reserve(1024 + tz.length * 16);
            zone = new TimeZone(tz);
          }
          directive += String.fromCharCode(selector);
          needsStat = true;
        } else if (!"pfhsdPHylYUGugmMiDnbkSF".includes(directive)) {
          if (source[index] === undefined || "({[".includes(directive)) {
            throw new UsageError("unsupported printf format directive or modifier");
          }
          parts.push({ start, end: index + 1 });
          await writeBytes(budget.context.stderr,
            encodeBytes(`find: warning: unrecognized format directive \`%${directive}'\n`), budget.context.signal);
          literal = ++index;
          continue;
        }
        if (directive === "S" && !hasSparseness) {
          budget.reserve(16384); // Exact double decimal digits and bounded arithmetic scratch.
          hasSparseness = true;
        }
        parts.push({ directive, width, precision, left, zero, alternate, sign });
        if ("sUGugmMiDnbkSF".includes(directive)) needsStat = true;
      }
      index++;
    } else {
      if (next === 99) { literal = source.length; break; }
      if (next !== undefined && Object.hasOwn(controls, next)) { parts.push({ byte: controls[next]! }); index++; }
      else if (next !== undefined && next >= 48 && next <= 55) {
        let value = 0;
        const end = Math.min(source.length, index + 3);
        while (index < end && source[index]! >= 48 && source[index]! <= 55) {
          { const s = budget.step(); if (s) await s; }
          value = value * 8 + source[index++]! - 48;
        }
        parts.push({ byte: value & 255 });
      } else if (next !== undefined) {
        parts.push({ start: index - 1, end: index + 1 });
        index++;
        await writeBytes(budget.context.stderr,
          encodeBytes(`find: warning: unrecognized escape \`\\${String.fromCharCode(next)}'\n`), budget.context.signal);
      } else throw new UsageError("unsupported printf format escape");
    }
    literal = index;
  }
  flush();
  return Object.assign(async (entry: FindFormatEntry) => {
    for (const part of parts) {
      { const s = budget.step(); if (s) await s; }
      if ("directive" in part) {
        await field(entry, part, budget, zone);
      }
      else if ("byte" in part) await budget.write(Uint8Array.of(part.byte));
      else await budget.write(source.subarray(part.start, part.end));
    }
    await budget.flush();
  }, { needsStat });
}
