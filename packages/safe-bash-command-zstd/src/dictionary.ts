import { readBytes, type CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic, UsageError } from "safe-bash-contracts/diagnostics";
import { planOperands, sourceBytes, unchangedSource, verifyOperandDestinations, type Operand } from "safe-bash-compression-engine/files";
import { trainZstdDictionary } from "safe-bash-compression-engine/codec-loader";
import { zstdDictionaryLimit, type CompressionOptions } from "safe-bash-compression-engine/options";
import { output } from "safe-bash-compression-engine/internal";

async function readSample(context: CommandContext, plan: Operand, limit: number): Promise<Uint8Array> {
  if (!plan.sourceStat || plan.sourceStat.size > BigInt(limit)) throw new PublicDiagnostic("Zstandard dictionary or samples exceed 32 MiB limit");
  const bytes = new Uint8Array(Number(plan.sourceStat.size));
  let offset = 0;
  for await (const chunk of readBytes(sourceBytes(context, plan, context.signal), context.signal)) {
    if (chunk.length > bytes.length - offset) throw new PublicDiagnostic("dictionary input size changed");
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function loadZstdDictionary(context: CommandContext, options: CompressionOptions): Promise<Operand[]> {
  const name = options.zstdDictionary ?? options.zstdPatchFrom;
  if (name === undefined) return [];
  if (name === "-") throw new UsageError("dictionary input must be a named file");
  const plans = await planOperands(context, { ...options, stdout: true, test: false, recursive: false, zstdFileLists: [], excludeCompressed: false, operands: [name] });
  try {
    options.zstd!.dictionary = await readSample(context, plans[0]!, zstdDictionaryLimit);
    options.zstd!.patch = options.zstdPatchFrom !== undefined;
    return plans;
  } catch (error) {
    await Promise.all(plans.map(plan => plan.release()));
    throw error;
  }
}

export async function trainDictionary(context: CommandContext, options: CompressionOptions): Promise<void> {
  if (options.operands.includes("-")) throw new UsageError("dictionary training requires named sample files");
  if (options.operands.length > 65536) throw new PublicDiagnostic("dictionary training exceeds 65536 samples");
  const capacity = options.zstdDictSize ?? 112640;
  if (capacity > zstdDictionaryLimit) throw new PublicDiagnostic("dictionary size exceeds 32 MiB limit");
  const plans = await planOperands(context, { ...options, stdout: true, keep: true, excludeCompressed: false });
  let destinations: Operand[] = [];
  try {
    if (plans.length > 65536) throw new PublicDiagnostic("dictionary training exceeds 65536 samples");
    if (!options.stdout) {
      destinations = await planOperands(context, { ...options, output: options.output ?? "dictionary", operands: ["-"], zstdFileLists: [], keep: true });
      await verifyOperandDestinations(context, [...plans, ...destinations]);
    }
    const samples: Uint8Array[] = [];
    let remaining = zstdDictionaryLimit;
    for (const plan of plans) {
      const sample = await readSample(context, plan, remaining);
      samples.push(sample);
      remaining -= sample.length;
    }
    const dictionary = await trainZstdDictionary(samples, capacity, options.zstdDictID ?? 0, context.signal);
    for (const plan of plans) await unchangedSource(context, plan);
    if (options.stdout) await output(context, dictionary);
    else {
      const plan = destinations[0]!;
      const parent = plan.destinationParent!;
      const entry = await plan.fs.publish!(parent.ino, parent.name, (async function* () { yield dictionary; })(), {
        expected: plan.destinationEntry?.attr.revision ?? null, ancestors: parent.ancestors,
        maxBytes: capacity, signal: context.signal,
      });
      await plan.fs.forget(entry.ino, 1);
    }
  } finally { await Promise.all([...plans, ...destinations].map(plan => plan.release())); }
}
