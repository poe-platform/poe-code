import { readBytes, writeBytes, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { FileOperation } from "./file-operation.js";
import { sourceBytes, unchangedSource, writeFileOperand, type Operand } from "./files.js";
import type { CompressionOptions } from "./options.js";
import { transform, type DecodedBudget } from "./stream.js";

export async function runOperand(context: CommandContext, plan: Operand, options: CompressionOptions, budget: DecodedBudget): Promise<boolean> {
  try {
  if (!options.decompress && options.zstd && plan.sourceStat
    && plan.sourceStat.size <= BigInt(Number.MAX_SAFE_INTEGER)) {
    options = { ...options, zstd: { ...options.zstd, streamSize: Number(plan.sourceStat.size) } };
  }
  if (plan.destination) {
    try {
      return await writeFileOperand(context, plan, options, budget);
    } finally {
      await yieldTurn();
    }
  }
  const operation = new FileOperation(context);
  try {
    await operation.run(() => unchangedSource({ ...context, fs: operation.fs, signal: operation.signal }, plan));
    const source = plan.source === "-" ? context.stdin
      : (signal: AbortSignal) => operation.ownSource(sourceBytes(context, plan, signal));
    return await operation.run(() => transform(source, async (bytes, signal) => {
      for await (const chunk of readBytes(bytes, signal)) {
        if (!options.test) await writeBytes(context.stdout, chunk, signal);
      }
    }, { ...options, ...(plan.gzipHeader ? { gzipHeader: plan.gzipHeader } : {}), force: options.force && (options.stdout || options.test || plan.source === "-") }, operation.signal, Infinity, budget, context.memoryBudget));
  } finally {
    await operation.close();
    await yieldTurn();
    context.signal.throwIfAborted();
  }
  } finally { await plan.release(); }
}
