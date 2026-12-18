import { resolveFusePath, readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { symbolicMode } from "./find-mode.js";
import { floorDivide, monthNames, TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { CommandFailure } from "safe-bash-calendar-engine/time-env/shared";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { codeOf } from "safe-bash-io-engine/internal";
import type { Entry } from "./expression.js";
import type { FindFormatBudget } from "./find-format.js";

// Virtual account databases only; never consult the host's user/group database.
async function identityNames(path: string, budget: FindFormatBudget): Promise<Map<number, string>> {
  const names = new Map<number, string>([[0, "root"]]);
  const decoder = new TextDecoder();
  let line = "";
  const record = () => {
    const fields = line.split(":", 4);
    const id = fields[2];
    if (fields[0] && id && [...id].every(c => c >= "0" && c <= "9")) {
      const number = Number(id);
      if (Number.isSafeInteger(number) && number <= 0xffff_ffff && (number === 0 || !names.has(number))) names.set(number, fields[0]);
    }
    line = "";
  };
  try {
    for await (const bytes of readFuseFileStream(budget.context.fs, path, { signal: budget.context.signal, chunkSize: 1024, maxBytes: 1_048_576 })) {
      // Admit decoded records, map entries and split scratch before decoding.
      budget.reserve(256 + bytes.length * 32);
      const text = decoder.decode(bytes, { stream: true });
      for (const character of text) {
        { const wait = budget.step(); if (wait) await wait; }
        if (character === "\n") record();
        else line += character;
      }
    }
    line += decoder.decode();
    if (line) record();
  } catch (error) {
    budget.context.signal.throwIfAborted();
    if (codeOf(error) !== "ENOENT" && codeOf(error) !== "ENOTDIR") throw error;
  }
  return names;
}

async function escapedName(value: string | Uint8Array, budget: FindFormatBudget): Promise<void> {
  // Encode strings in small slices; opaque native filename bytes stay unchanged.
  for (let start = 0; start < value.length;) {
    let end = Math.min(start + 1024, value.length);
    if (typeof value === "string" && end < value.length && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end--;
    const bytes = typeof value === "string" ? new TextEncoder().encode(value.slice(start, end)) : value.subarray(start, end);
    let text = "";
    for (const byte of bytes) {
      { const wait = budget.step(); if (wait) await wait; }
      const escape = byte === 32 ? "\\ " : byte === 34 ? '\\"' : byte === 92 ? "\\\\"
        : byte === 8 ? "\\b" : byte === 9 ? "\\t" : byte === 10 ? "\\n" : byte === 12 ? "\\f" : byte === 13 ? "\\r" : undefined;
      text += escape ?? (byte < 33 || byte > 126 ? `\\${byte.toString(8).padStart(3, "0")}` : String.fromCharCode(byte));
    }
    await budget.text(text);
    start = end;
  }
}

export function createFindListing(budget: FindFormatBudget, startedAt: number): (entry: Entry) => Promise<void> {
  // One escaped UTF-8 slice can expand to four ASCII bytes per source byte.
  budget.reserve(32 * 1024);
  const context = budget.context;
  const unit = context.env.POSIXLY_CORRECT === undefined ? 1024n : 512n;
  let zone: TimeZone;
  try { zone = new TimeZone(context.env.TZ ?? "UTC"); }
  catch (error) {
    if (error instanceof CommandFailure) throw new PublicDiagnostic(error.message);
    throw error;
  }
  let users: Map<number, string> | undefined, groups: Map<number, string> | undefined;
  return async entry => {
    const stat = entry.stat!;
    for (const field of ["ino", "allocatedBytes", "mode", "nlink", "uid", "gid", "mtimeNs"] as const) {
      if (stat[field] === undefined) throw new FsError("ENOTSUP", { message: `${field} unavailable` });
    }
    const date = zone.fields(stat.mtimeNs!);
    const age = BigInt(Math.floor(startedAt / 1000)) - floorDivide(stat.mtimeNs!, 1_000_000_000n);
    const recent = age >= -3600n && age <= 180n * 86_400n;
    const time = recent ? `${String(date.hour).padStart(2, "0")}:${String(date.minute).padStart(2, "0")}` : String(date.year).padStart(5, " ");
    users ??= await identityNames("/etc/passwd", budget);
    groups ??= await identityNames("/etc/group", budget);
    let link: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
    let release: (() => void) | undefined;
    try {
      let target: Uint8Array | undefined;
      if (entry.type === "symlink") {
        link = await resolveFusePath(context.fs, entry.path, { signal: context.signal, followFinal: false });
        const bytes = 128 + Number(link.attr.size);
        if (!Number.isSafeInteger(bytes) || link.attr.size < 0n) throw new RangeError("find link target allocation is too large");
        release = context.memoryBudget?.reserve(bytes);
        target = await context.fs.readlink(link.ino, { signal: context.signal });
        context.signal.throwIfAborted();
        context.checkBudget?.();
        if (BigInt(target.length) > link.attr.size) throw new FsError("EIO", { syscall: "readlink", message: "link target exceeds reported size" });
      }
      const mode = symbolicMode(stat);
      await budget.text(`${String(stat.ino).padStart(9)} ${((stat.allocatedBytes! + unit - 1n) / unit).toString().padStart(6)} ${mode} ${String(stat.nlink).padStart(3)} `);
      await budget.text((users.get(stat.uid!) ?? String(stat.uid)).padEnd(8));
      await budget.text(" ");
      await budget.text((groups.get(stat.gid!) ?? String(stat.gid)).padEnd(8));
      await budget.text(` ${String(stat.size).padStart(8)} ${monthNames[date.month - 1]!.slice(0, 3)} ${String(date.day).padStart(2)} ${time} `);
      await escapedName(entry.display, budget);
      if (target) {
        await budget.text(" -> ");
        await escapedName(target, budget);
      }
      await budget.text("\n");
      await budget.flush();
    } finally {
      release?.();
      await link?.forget();
    }
  };
}
