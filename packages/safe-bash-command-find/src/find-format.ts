import { type CommandContext,type FuseStat } from "safe-bash-contracts";
import { shellValueByteLength, shellValueBytes,type ShellValue } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { output,UsageError } from "safe-bash-io-engine/internal";

export interface FindFormatEntry {
  readonly display: string | Uint8Array;
  readonly root: string | Uint8Array;
  readonly relative: string | Uint8Array;
  readonly depth: number;
  readonly stat?: FuseStat;
  readonly type?: FuseStat["type"];
}

type Part = { readonly start: number; readonly end: number } | { readonly directive: string } | { readonly byte: number };
const controls: Readonly<Record<number, number>> = { 97: 7, 98: 8, 102: 12, 110: 10, 114: 13, 116: 9, 118: 11, 92: 92 };

/** Cooperative formatting and bounded output batches across all matched entries. */
export class FindFormatBudget {
  private untilYield = 4096;
  private readonly pending: Uint8Array;
  private readonly releases: (() => void)[] = [];
  private used = 0;

  constructor(readonly context: CommandContext) {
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

  async text(text: string, start = 0, finish = text.length): Promise<void> {
    // Bound each encoding allocation independently of the full pathname length.
    for (let offset = start; offset < finish;) {
      let end = Math.min(finish, offset + 1024);
      if (end < finish && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
      const part = text.slice(offset, end);
      await this.write(encodeBytes(part));
      offset = end;
    }
  }
}

async function field(entry: FindFormatEntry, code: string, budget: FindFormatBudget): Promise<string | Uint8Array | undefined> {
  if (code === "p") return entry.display;
  if (code === "P") return entry.relative;
  if (code === "H") return entry.root;
  if (code === "s") return String(entry.stat!.size);
  if (code === "d") return String(entry.depth);
  if (code === "y") return ({ file: "f", directory: "d", symlink: "l", character: "c", fifo: "p", socket: "s" })[entry.type ?? entry.stat!.type];
  let end = entry.display.length;
  while (end > 1 && (entry.display[end - 1] === "/" || entry.display[end - 1] === 47)) { { const s = budget.step(); if (s) await s; } end--; }
  let slash = end - 1;
  while (slash >= 0 && entry.display[slash] !== "/" && entry.display[slash] !== 47) { { const s = budget.step(); if (s) await s; } slash--; }
  const start = code === "f" ? slash + 1 : 0;
  const finish = code === "f" ? end : slash === 0 ? 1 : slash;
  if (code === "f" && end === 1 && (entry.display[0] === "/" || entry.display[0] === 47)) return "/";
  if (code === "h" && slash < 0) return ".";
  if (typeof entry.display === "string") await budget.text(entry.display, start, finish);
  else await budget.write(entry.display.subarray(start, finish));
  return undefined;
}

/** Linear scan in admitted format bytes; no native formatting or regexp engine. */
export async function compileFindFormat(value: ShellValue, budget: FindFormatBudget): Promise<((entry: FindFormatEntry) => Promise<void>) & { readonly needsStat: boolean }> {
  budget.reserve(shellValueByteLength(value) + 128);
  const source = shellValueBytes(value);
  const parts: Part[] = [];
  let needsStat = false;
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
    const next = source[++index];
    budget.reserve(96);
    if (byte === 37) {
      if (next === 37) parts.push({ byte: 37 });
      else if (next !== undefined && "pfhsdPHy".includes(String.fromCharCode(next))) {
        const directive = String.fromCharCode(next);
        parts.push({ directive });
        if (directive === "s") needsStat = true;
      }
      else throw new UsageError("unsupported printf format directive or modifier");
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
      } else throw new UsageError("unsupported printf format escape");
    }
    literal = index;
  }
  flush();
  return Object.assign(async (entry: FindFormatEntry) => {
    for (const part of parts) {
      { const s = budget.step(); if (s) await s; }
      if ("directive" in part) {
        const value = await field(entry, part.directive, budget);
        if (typeof value === "string") await budget.text(value);
        else if (value) await budget.write(value);
      }
      else if ("byte" in part) await budget.write(Uint8Array.of(part.byte));
      else await budget.write(source.subarray(part.start, part.end));
    }
    await budget.flush();
  }, { needsStat });
}
