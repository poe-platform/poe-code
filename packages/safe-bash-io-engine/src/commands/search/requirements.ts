import { readFuseFileStream, type FusePath } from "@poe-code/safe-fs/runtime-core";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { CommandContext } from "safe-bash-contracts/command";
import { FsError } from "safe-bash-contracts/errors";
import { readBytes, type ByteSource } from "safe-bash-contracts/io";
import { assertCommandRequirements, type CommandFileSystemRequirement } from "safe-bash-contracts/command-requirements";
import { input } from "../../input.js";
import { pathOf } from "safe-bash-contracts/path";
import { inputRequirements } from "../../portable-requirements.js";

export const grepRequirements: readonly CommandFileSystemRequirement[] = [
  ...inputRequirements,
  { id: "metadata", description: "Inspect recursive grep operands", operations: ["getattr"] },
  { id: "directory", description: "Walk grep directories", operations: ["opendir","readdir","releasedir","lookup","readlink"] },
  { id: "pattern-file", description: "Read grep pattern files (-f)", operations: ["open","read","release"] },
];

export const searchRequirements: readonly CommandFileSystemRequirement[] = [
  ...inputRequirements,
  { id: "metadata", description: "Inspect named search operands", operations: ["getattr"] },
  { id: "pattern-file", description: "Read rg pattern files (-f)", operations: ["open","read","release"] },
  { id: "directory", description: "Walk directories, including --files", operations: ["getattr","opendir","readdir","releasedir","lookup","readlink"] },
  { id: "canonical", description: "Resolve followed directory links for loop detection", operations: ["lookup","readlink"] },
  { id: "ignore-file", description: "Read directory ignore files unless disabled", operations: ["open","read","release"] },
];

export const sedRequirements: readonly CommandFileSystemRequirement[] = [
  ...inputRequirements,
  { id: "script-file", description: "Read sed program files (-f)", operations: ["open","read","release"] },
  { id: "script-read", description: "Read files referenced by sed r instructions", operations: ["open","read","release"] },
  { id: "script-output", description: "Write files referenced by sed w instructions", operations: ["create","write"], mutates: true },
  { id: "in-place", description: "Replace edited files while preserving their hard links (-i)", operations: ["getattr","write","open","read","release","publish"], mutates: true },
  { id: "backup", description: "Atomically publish original snapshots with edited files (-iSUFFIX)", operations: ["write","publish"], mutates: true },
];

export async function assertPathRequirements(
  context: CommandContext, requirements: readonly CommandFileSystemRequirement[], modes: readonly string[], paths: readonly string[],
): Promise<void> {
  if (!paths.length) return;
  assertCommandRequirements(context, requirements, modes);
}

const SYNC_DONE_RESULT: IteratorResult<Uint8Array> = Object.freeze({ value: undefined, done: true });
const RESOLVED_DONE_RESULT: Promise<IteratorResult<Uint8Array>> = Promise.resolve(SYNC_DONE_RESULT);

export function createSyncSingleChunkByteSource(bytes: Uint8Array, signal: AbortSignal): ByteSource {
  let consumed = false;
  return {
    [Symbol.asyncIterator]() {
      return this as unknown as AsyncIterator<Uint8Array>;
    },
    tryNextSync(): IteratorResult<Uint8Array> {
      signal.throwIfAborted();
      if (consumed) return SYNC_DONE_RESULT;
      consumed = true;
      return bytes.byteLength > 0 ? { value: bytes, done: false } : SYNC_DONE_RESULT;
    },
    next(): Promise<IteratorResult<Uint8Array>> {
      try {
        signal.throwIfAborted();
        if (consumed) return RESOLVED_DONE_RESULT;
        consumed = true;
        return bytes.byteLength > 0 ? Promise.resolve({ value: bytes, done: false }) : RESOLVED_DONE_RESULT;
      } catch (err) {
        return Promise.reject(err);
      }
    },
    return(): Promise<IteratorResult<Uint8Array>> {
      consumed = true;
      return RESOLVED_DONE_RESULT;
    },
  } as unknown as ByteSource;
}

export async function* requiredFileInput(
  context: CommandContext, requirements: readonly CommandFileSystemRequirement[], mode: string, file: FusePath, maxBytes: number,
): ByteSource {
  assertCommandRequirements(context, requirements, [mode]);
  const path = typeof file === "string" && file !== "-" ? pathOf(context, file) : file;
  let stream = file === "-" ? undefined : readFuseFileStream(context.fs, path, { signal: context.signal });
  let unregisterCleanup: (() => void) | undefined;
  if (stream) {
    const cleanup = async () => { await stream?.return(undefined); };
    const registerScopeCleanup = (context as { registerScopeCleanup?: (cleanup: () => Promise<void>) => () => void }).registerScopeCleanup;
    if (registerScopeCleanup) unregisterCleanup = registerScopeCleanup.call(context, cleanup);
    else context.registerCleanup?.(cleanup);
  }
  let bytes = 0, bytesSinceYield = 0;
  for await (const chunk of readBytes(stream ?? input(context), context.signal)) {
    if (stream) context.inputBudget?.check(bytes + chunk.byteLength);
    if (chunk.byteLength > maxBytes - bytes) throw new FsError("EFBIG", {
      syscall: "read", path: typeof path === "object" ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(path.bytes()) : path,
      message: "input file byte limit exceeded",
    });
    bytes += chunk.byteLength;
    yield chunk;
    bytesSinceYield += chunk.byteLength;
    if (bytesSinceYield >= 4 * 1024 * 1024) {
      await yieldTurn(context.signal);
      bytesSinceYield = 0;
    }
  }
  // Only natural exhaustion retires cleanup; interrupted reads still own it.
  stream = undefined;
  unregisterCleanup?.();
}
