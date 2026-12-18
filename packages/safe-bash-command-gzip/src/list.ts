import type { CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { CodecReader } from "safe-bash-compression-engine/codec";
import { FileOperation } from "safe-bash-compression-engine/file-operation";
import { sourceBytes, type Operand } from "safe-bash-compression-engine/files";
import { gunzipMembers } from "safe-bash-compression-engine/gunzip";
import type { DecodedBudget } from "safe-bash-compression-engine/stream";
import { output } from "safe-bash-io-engine/internal";

export async function gzipListEntry(context: CommandContext, plan: Operand, decodedBudget: DecodedBudget, restoreTime = false) {
  const operation = new FileOperation(context);
  try {
    return await operation.run(async () => {
      const source = plan.source === "-" ? context.stdin : sourceBytes(context, plan, operation.signal);
      const reader = new CodecReader(operation.ownSource(source), operation.signal);
      let compressed = 0;
      let headerCrc = -1;
      const byte = async (): Promise<number> => {
        if (compressed && compressed % 4096 === 0) await yieldTurn(operation.signal);
        const chunk = await reader.chunk();
        if (!chunk) throw new PublicDiagnostic("unexpected end of file");
        const value = chunk[0]!;
        reader.restore(chunk.subarray(1));
        compressed++;
        // Incremental IEEE CRC32 keeps optional fields out of retained memory.
        headerCrc ^= value;
        for (let bit = 0; bit < 8; bit++) headerCrc = (headerCrc >>> 1) ^ ((headerCrc & 1) ? 0xedb88320 : 0);
        return value;
      };
      try {
        const first = await byte();
        const second = await byte();
        if (first !== 31 || (second !== 139 && second !== 158)) {
          const method = first === 31 ? new Map([[157, "compr"], [30, "pack"], [160, "lzh"]]).get(second)
            : first === 80 && second === 75 ? "defla" : undefined;
          if (!method) throw new PublicDiagnostic("not in gzip format");
          const input = (async function* () {
            yield Uint8Array.of(first, second);
            for (;;) {
              const chunk = await reader.chunk();
              if (!chunk) return;
              compressed += chunk.length;
              yield chunk;
            }
          })();
          let uncompressed = 0;
          for await (const chunk of gunzipMembers(input, operation.signal, false, () => {})) {
            decodedBudget.admit(chunk.length);
            uncompressed += chunk.length;
          }
          // ZIP decoding stops before its central directory. Count the remaining
          // archive bytes too, without retaining them or extracting any files.
          for (;;) {
            const chunk = await reader.chunk();
            if (!chunk) break;
            compressed += chunk.length;
          }
          return { compressed, uncompressed, overhead: 0, method, crc: -1,
            mtime: Number((plan.sourceStat?.mtimeNs ?? 0n) / 1000000000n) };
        }
        if (await byte() !== 8) throw new PublicDiagnostic("unknown compression method");
        const flags = await byte();
        if (flags & 0xe0) throw new PublicDiagnostic("invalid gzip header flags");
        let mtime = 0;
        for (let i = 0; i < 4; i++) mtime += (await byte()) * 2 ** (8 * i);
        await byte(); await byte(); // XFL and OS.
        if (plan.sourceStat && (!restoreTime || !mtime)) mtime = Number((plan.sourceStat.mtimeNs ?? 0n) / 1000000000n);
        if (flags & 4) {
          const length = (await byte()) | ((await byte()) << 8);
          for (let i = 0; i < length; i++) await byte();
        }
        for (const flag of [8, 16]) if (flags & flag) {
          while (await byte() !== 0) { /* Skip the stored name/comment without retaining it. */ }
        }
        if (flags & 2) {
          const actual = (headerCrc ^ -1) & 0xffff;
          const expected = (await byte()) | ((await byte()) << 8);
          if (actual !== expected) throw new PublicDiagnostic("header crc mismatch");
        }
        const overhead = compressed + 8;
        const release = context.memoryBudget?.reserve(8);
        try {
          const trailer = new Uint8Array(8);
          for (;;) {
            const chunk = await reader.chunk();
            if (!chunk) break;
            compressed += chunk.length;
            if (chunk.length >= trailer.length) trailer.set(chunk.subarray(-8));
            else {
              trailer.copyWithin(0, chunk.length);
              trailer.set(chunk, trailer.length - chunk.length);
            }
          }
          if (compressed < overhead + 2) throw new PublicDiagnostic("unexpected end of file");
          // Like GNU gzip, listing reads the last member's ISIZE (modulo 2^32).
          const view = new DataView(trailer.buffer);
          return { compressed, uncompressed: view.getUint32(4, true), overhead, crc: view.getUint32(0, true), mtime };
        } finally { release?.(); }
      } finally { await reader.close(); }
    });
  } finally { await operation.close(); context.signal.throwIfAborted(); }
}

export async function printGzipListEntry(
  context: CommandContext, entry: { compressed: number; uncompressed: number; overhead: number; method?: string; crc?: number; mtime?: number }, name: string, verbose = false,
): Promise<void> {
  let prefix = "";
  if (verbose) {
    prefix = " ".repeat(28);
    if (entry.crc !== undefined && entry.mtime !== undefined) {
      const date = new Date(entry.mtime * 1000);
      const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getUTCMonth()];
      const time = `${month} ${String(date.getUTCDate()).padStart(2)} ${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
      const crc = entry.crc === -1 ? "ffffffffffffffff" : entry.crc.toString(16).padStart(8, "0");
      prefix = `${(entry.method ?? "defla").padEnd(5)} ${crc} ${time} `;
    }
  }
  await output(context, `${prefix}${String(entry.compressed).padStart(19)} ${String(entry.uncompressed).padStart(19)} ${gzipRatio(entry.compressed, entry.uncompressed, entry.overhead)} ${name}\n`);
}

export function gzipRatio(compressed: number, uncompressed: number, overhead: number): string {
  const ratio = uncompressed === 0 ? 0 : 100 * (1 - (compressed - overhead) / uncompressed);
  return `${ratio.toFixed(1).padStart(5)}%`;
}

export function gzipListName(plan: Operand, suffix = ".gz"): string {
  if (plan.source === "-") return "stdout";
  const name = plan.name ?? plan.source;
  const lower = name.toLowerCase();
  const matched = [suffix, ".gz", ".z", "-gz", "-z", "_z"].find(value => lower.endsWith(value.toLowerCase()));
  if (matched) return name.slice(0, -matched.length);
  if (lower.endsWith(".tgz") || lower.endsWith(".taz")) return name.slice(0, -4) + ".tar";
  return name;
}
