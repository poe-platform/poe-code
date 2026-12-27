import type { CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { escapeText, writeDiagnostic } from "safe-bash-contracts/escaping";
import { yieldTurn } from "safe-bash-contracts/yield";
import { CodecReader } from "safe-bash-compression-engine/codec";
import { sourceBytes, type Operand } from "safe-bash-compression-engine/files";

export interface ZstdListing {
  frames: number;
  skips: number;
  compressed: number;
  uncompressed: bigint;
  knownSize: boolean;
  checksummed: boolean;
  window?: bigint;
  dictionary?: number;
  checksum?: number;
}

/** Read frame/block headers without decoding or retaining compressed payloads. */
export async function inspectZstd(context: CommandContext, plan: Operand): Promise<ZstdListing> {
  if (plan.source === "-") throw new PublicDiagnostic("--list does not support reading from standard input");
  const reader = new CodecReader(sourceBytes(context, plan, context.signal), context.signal);
  const listing: ZstdListing = { frames: 0, skips: 0, compressed: 0, uncompressed: 0n, knownSize: true, checksummed: false };
  let conflictingDictionaries = false;
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  const consume = async (length: number, target?: Uint8Array): Promise<void> => {
    let offset = 0;
    while (offset < length) {
      const bytes = await reader.chunk();
      if (!bytes) throw new PublicDiagnostic("reached end of file with incomplete frame");
      const count = Math.min(bytes.length, length - offset);
      target?.set(bytes.subarray(0, count), offset);
      offset += count;
      listing.compressed += count;
      reader.restore(bytes.subarray(count));
    }
  };
  try {
    for (;;) {
      const next = await reader.chunk();
      if (!next) break;
      reader.restore(next);
      await yieldTurn(context.signal);
      await consume(4, header);
      const magic = view.getUint32(0, true);
      listing.frames++;
      if ((magic & 0xfffffff0) === 0x184d2a50) {
        await consume(4, header);
        await consume(view.getUint32(0, true));
        listing.skips++;
        continue;
      }
      if (magic !== 0xfd2fb528) throw new PublicDiagnostic("not compressed by zstd");
      await consume(1, header);
      const descriptor = header[0]!;
      if (descriptor & 8) throw new PublicDiagnostic("invalid Zstandard frame header");
      const singleSegment = (descriptor & 32) !== 0;
      const checksum = (descriptor & 4) !== 0;
      listing.checksummed ||= checksum;
      if (!singleSegment) {
        await consume(1, header);
        const base = 1n << BigInt(10 + (header[0]! >>> 3));
        const window = base + (base / 8n) * BigInt(header[0]! & 7);
        if (window > (listing.window ?? 0n)) listing.window = window;
      }
      const dictionaryBytes = [0, 1, 2, 4][descriptor & 3]!;
      header.fill(0);
      await consume(dictionaryBytes, header);
      const dictionary = view.getUint32(0, true);
      conflictingDictionaries ||= listing.dictionary !== undefined && listing.dictionary !== dictionary;
      listing.dictionary = dictionary;
      const sizeBytes = [singleSegment ? 1 : 0, 2, 4, 8][descriptor >>> 6]!;
      if (!sizeBytes) listing.knownSize = false;
      else {
        await consume(sizeBytes, header);
        let size = 0n;
        for (let index = sizeBytes - 1; index >= 0; index--) size = (size << 8n) | BigInt(header[index]!);
        size += sizeBytes === 2 ? 256n : 0n;
        listing.uncompressed += size;
        if (singleSegment && size > (listing.window ?? 0n)) listing.window = size;
      }
      let blocks = 0;
      for (;;) {
        if (++blocks % 64 === 0) await yieldTurn(context.signal);
        await consume(3, header);
        const block = header[0]! | (header[1]! << 8) | (header[2]! << 16);
        const type = (block >>> 1) & 3;
        const size = block >>> 3;
        if (type === 3 || size > 128 * 1024) throw new PublicDiagnostic("invalid Zstandard block header");
        await consume(type === 1 ? 1 : size);
        if (block & 1) break;
      }
      if (checksum) { await consume(4, header); listing.checksum = view.getUint32(0, true); }
    }
    if (!listing.frames) throw new PublicDiagnostic("not compressed by zstd");
    if (conflictingDictionaries) {
      listing.dictionary = 0;
      await writeDiagnostic(context.stderr, "WARNING: File contains multiple frames with different dictionary IDs. Showing dictID 0 instead", context.signal);
    }
    return listing;
  } finally { await reader.close(); }
}

function sizeText(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return `${(unit ? bytes.toFixed(bytes >= 100 ? 0 : bytes >= 10 ? 1 : bytes > 1 ? 2 : 3) : String(bytes)).padStart(7)} ${units[unit]!.padStart(3)}`;
}

export function formatZstdListing(listing: ZstdListing, name: string, showCheck = true): string {
  const size = listing.knownSize ? sizeText(Number(listing.uncompressed)).padStart(13) : " ".repeat(13);
  const ratio = listing.knownSize ? (Number(listing.uncompressed) / listing.compressed).toFixed(3).padStart(5) : " ".repeat(5);
  const check = showCheck ? listing.checksummed && listing.frames > listing.skips ? "XXH64" : " None" : "     ";
  return `${String(listing.frames).padStart(6)} ${String(listing.skips).padStart(6)} ${sizeText(listing.compressed)} ${size}  ${ratio}  ${check}  ${escapeText(name, "display")}\n`;
}

export function formatZstdVerboseListing(listing: ZstdListing, name: string): string {
  const size = (bytes: bigint | number) => `${sizeText(Number(bytes)).trim().split(" ").filter(Boolean).join(" ")} (${bytes} B)`;
  let text = `${escapeText(name, "display")} \n# Zstandard Frames: ${listing.frames - listing.skips}\n`;
  if (listing.skips) text += `# Skippable Frames: ${listing.skips}\n`;
  text += `DictID: ${listing.dictionary ?? 0}\nWindow Size: ${size(listing.window ?? 0n)}\nCompressed Size: ${size(listing.compressed)}\n`;
  if (listing.knownSize) text += `Decompressed Size: ${size(listing.uncompressed)}\nRatio: ${(Number(listing.uncompressed) / listing.compressed).toFixed(4)}\n`;
  text += `Check: ${listing.checksummed ? "XXH64" : "None"}`;
  if (listing.frames - listing.skips === 1 && listing.checksum !== undefined) text += ` ${listing.checksum.toString(16).padStart(8, "0")}`;
  return text + "\n\n";
}
