import { readFuseFileStream, statFusePath } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { codeOf, lines } from "safe-bash-io-engine/internal";
import { yieldTurn } from "safe-bash-contracts/yield";
import { ListingMemory } from "./listing-memory.js";

export async function readAccountNames(context: CommandContext, path: string, retained: ListingMemory): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  try {
    const stat = await statFusePath(context.fs, path, { signal: context.signal });
    // Account lookups never consume a device or pipe supplied as an account file.
    if (stat.type !== "file") return names;
    using buffer = new ListingMemory(context.memoryBudget);
    buffer.reserve(4096);
    using record = new ListingMemory(context.memoryBudget);
    let reserved = 0;
    const source = readFuseFileStream(context.fs, path, { signal: context.signal, chunkSize: 4096 });
    for await (const line of lines(source, 10, undefined, size => {
      context.checkBudget?.();
      if (size > reserved) { record.reserve(512 + (size - reserved) * 16); reserved = size; }
    })) {
      try {
        await yieldTurn(context.signal);
        context.checkBudget?.();
        const fields = new TextDecoder().decode(line.bytes).split(":");
        const name = fields[0]!, id = fields[2];
        if (!name || name.startsWith("#") || !id) continue;
        let valid = true;
        for (const digit of id) { context.checkBudget?.(); if (digit < "0" || digit > "9") { valid = false; break; } }
        const number = Number(id);
        if (!valid || !Number.isSafeInteger(number) || names.has(number)) continue;
        retained.reserve(128 + name.length * 2);
        names.set(number, name);
      } finally { record[Symbol.dispose](); reserved = 0; }
    }
  } catch (error) {
    context.signal.throwIfAborted();
    // Unavailable account databases leave numeric identities, like failed NSS lookups.
    if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ENOTSUP", "ELOOP"].includes(codeOf(error) ?? "")) throw error;
  }
  return names;
}
