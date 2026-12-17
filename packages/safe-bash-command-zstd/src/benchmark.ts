import { readBytes, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic, UsageError } from "safe-bash-contracts/diagnostics";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { yieldTurn } from "safe-bash-contracts/yield";
import { sourceBytes, type Operand } from "safe-bash-compression-engine/files";
import type { CompressionOptions } from "safe-bash-compression-engine/options";
import { transform, type DecodedBudget } from "safe-bash-compression-engine/stream";

const inputLimit = 32 * 1024 * 1024;
const compressedLimit = 64 * 1024 * 1024;

export async function benchmark(context: CommandContext, options: CompressionOptions, plans: readonly Operand[], budget: DecodedBudget): Promise<void> {
  const controls = options.zstdBenchmark!;
  context.signal.throwIfAborted();
  const samples: { name: string; bytes: Uint8Array }[] = [];
  let total = 0;
  for (const plan of plans) {
    if (!plan.sourceStat) throw new UsageError("benchmark input must be a named file");
    if (plan.sourceStat.size > BigInt(inputLimit - total)) throw new PublicDiagnostic("benchmark input exceeds 32 MiB limit");
    const bytes = new Uint8Array(Number(plan.sourceStat.size));
    let offset = 0;
    for await (const chunk of readBytes(sourceBytes(context, plan, context.signal), context.signal)) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    total += bytes.length;
    samples.push({ name: plan.name ?? plan.source, bytes });
  }
  if (!samples.length) {
    if (options.operands.length || options.zstdFileLists) return;
    if (options.decompress) throw new UsageError("decompression benchmark requires compressed input files");
    // Deterministic, compressible synthetic data; no host randomness or files.
    const bytes = new Uint8Array(10 * 1024 * 1024);
    for (let offset = 0; offset < bytes.length; offset += 65536) {
      context.signal.throwIfAborted();
      for (let index = offset; index < Math.min(offset + 65536, bytes.length); index++) bytes[index] = (index * 31 + (index >>> 8)) & 255;
      await yieldTurn(context.signal);
    }
    samples.push({ name: "Synthetic 10 MiB", bytes });
  }
  const groups = controls.separate ? samples.map(sample => [sample]) : [samples];
  const seconds = controls.seconds ?? 3;
  for (const group of groups) {
    const name = group.length === 1 ? group[0]!.name : `${group.length} files`;
    const blocks: Uint8Array[] = [];
    for (const sample of group) {
      const size = options.decompress ? sample.bytes.length || 1 : controls.blockSize ?? (sample.bytes.length || 1);
      if (Math.max(1, Math.ceil(sample.bytes.length / size)) > 65536 - blocks.length) throw new PublicDiagnostic("benchmark exceeds 65536 blocks");
      if (!sample.bytes.length) blocks.push(sample.bytes);
      for (let offset = 0; offset < sample.bytes.length; offset += size) blocks.push(sample.bytes.subarray(offset, offset + size));
    }
    const inputBytes = blocks.reduce((sum, block) => sum + block.length, 0);
    for (let level = options.level; level <= Math.max(options.level, controls.end ?? options.level); level++) {
      let encoded: Uint8Array[][] = options.decompress ? blocks.map(block => [block]) : [];
      let compressedBytes = options.decompress ? inputBytes : 0;
      let compressionSpeed = 0;
      const codecOptions = { ...options, level, test: false, passthrough: false, force: false };
      if (!options.decompress) {
        const start = performance.now();
        let iterations = 0;
        do {
          encoded = [];
          compressedBytes = 0;
          for (const block of blocks) {
            const chunks: Uint8Array[] = [];
            await transform((async function* (): ByteSource { yield block; })(), async output => {
              for await (const chunk of output) {
                if (chunk.length > compressedLimit - compressedBytes) throw new PublicDiagnostic("benchmark compressed data exceeds 64 MiB limit");
                compressedBytes += chunk.length;
                chunks.push(chunk.slice());
              }
            }, { ...codecOptions, decompress: false, zstd: { ...options.zstd!, streamSize: block.length } }, context.signal);
            encoded.push(chunks);
          }
          iterations++;
          await yieldTurn(context.signal);
        } while (performance.now() - start < seconds * 1000);
        compressionSpeed = inputBytes * iterations / Math.max(performance.now() - start, 0.001) / 1000;
      }
      const start = performance.now();
      let iterations = 0;
      let decodedBytes = 0;
      do {
        decodedBytes = 0;
        for (const [index, chunks] of encoded.entries()) {
          let offset = 0;
          const expected = options.decompress ? undefined : blocks[index]!;
          await transform((async function* (): ByteSource { yield* chunks; })(), async output => {
            for await (const chunk of output) {
              if (expected && (chunk.length > expected.length - offset || chunk.some((byte, index) => byte !== expected[offset + index]))) {
                throw new PublicDiagnostic("benchmark round-trip verification failed");
              }
              offset += chunk.length;
              decodedBytes += chunk.length;
            }
          }, { ...codecOptions, decompress: true }, context.signal, Infinity, budget);
          if (expected && offset !== expected.length) throw new PublicDiagnostic("benchmark round-trip verification failed");
        }
        iterations++;
        await yieldTurn(context.signal);
      } while (performance.now() - start < seconds * 1000);
      const decompressionSpeed = decodedBytes * iterations / Math.max(performance.now() - start, 0.001) / 1000;
      if (options.quiet < 2) {
        await writeDiagnostic(context.stderr, `${level}# ${name}: ${decodedBytes} -> ${compressedBytes} (${(decodedBytes / Math.max(compressedBytes, 1)).toFixed(3)}), ${compressionSpeed.toFixed(2)} MB/s, ${decompressionSpeed.toFixed(2)} MB/s\n`, context.signal);
      }
    }
  }
}
