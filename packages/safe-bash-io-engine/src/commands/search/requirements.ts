import { readFileStream } from "safe-bash-contracts/filesystem";
import type { FileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts/command";
import { FsError } from "safe-bash-contracts/errors";
import { readBytes, type ByteSource } from "safe-bash-contracts/io";
import { assertCommandRequirements, type CommandFileSystemRequirement } from "safe-bash-contracts/command-requirements";
import { tryReadMemoryFileViewSync, tryResolveMemoryDevicePath } from "@poe-code/safe-fs/runtime-core";
import { getRuntimeBackingFileSystem } from "safe-bash-contracts/runtime-control";
import { input, pathOf } from "../../internal.js";
import { inputRequirements } from "../../portable-requirements.js";

export const grepRequirements: readonly CommandFileSystemRequirement[] = [
  ...inputRequirements,
  { id: "metadata", description: "Inspect recursive grep operands", capabilities: ["stat"] },
  { id: "directory", description: "Walk grep directories", capabilities: ["readdir", "realpath"] },
  { id: "pattern-file", description: "Read grep pattern files (-f)", capabilities: [], anyOf: [["streamingRead"], ["retainedRead"], ["read"]] },
];

export const searchRequirements: readonly CommandFileSystemRequirement[] = [
  ...inputRequirements,
  { id: "metadata", description: "Inspect named search operands", capabilities: ["stat"] },
  { id: "pattern-file", description: "Read rg pattern files (-f)", capabilities: ["read"] },
  { id: "directory", description: "Walk directories, including --files", capabilities: ["stat", "readdir", "realpath"] },
  { id: "canonical", description: "Resolve followed directory links for loop detection", capabilities: ["realpath"] },
  { id: "ignore-file", description: "Read directory ignore files unless disabled", capabilities: ["read"] },
];

export const sedRequirements: readonly CommandFileSystemRequirement[] = [
  ...inputRequirements,
  { id: "script-file", description: "Read sed program files (-f)", capabilities: ["read"] },
  { id: "script-read", description: "Read files referenced by sed r instructions", capabilities: [], anyOf: [["streamingRead"], ["retainedRead"], ["read"]] },
  { id: "script-output", description: "Truncate and append files referenced by sed w instructions", capabilities: ["write", "append"], mutates: true },
  { id: "in-place", description: "Replace edited files while preserving their hard links (-i)", capabilities: ["stat", "write", "retainedRead", "atomicFileMutation", "atomicFileStaging", "atomicStagingAncestry", "retainedStagingCleanup"], mutates: true },
  { id: "backup", description: "Conditionally write retained original bytes to backups (-iSUFFIX)", capabilities: ["write", "atomicFileMutation"], mutates: true },
];

export async function assertPathRequirements(
  context: CommandContext, requirements: readonly CommandFileSystemRequirement[], modes: readonly string[], paths: readonly string[],
): Promise<void> {
  if (!paths.length) return;
  assertCommandRequirements(context, requirements, modes);
  if (!context.fs.capabilitiesFor) return;
  const backing = getRuntimeBackingFileSystem(context.fs);
  if (backing !== undefined && backing.capabilitiesFor === undefined) {
    let allSafe = true;
    for (let i = 0; i < paths.length; i++) {
      if (tryResolveMemoryDevicePath(backing, pathOf(context, paths[i]!)) === undefined) {
        allSafe = false;
        break;
      }
    }
    if (allSafe) return;
  }
  for (const path of new Set(paths)) {
    try {
      const capabilities = await context.fs.capabilitiesFor(pathOf(context, path), {
        signal: context.signal,
        stagingAncestry: requirements.some(requirement => modes.includes(requirement.id) && requirement.capabilities.includes("atomicStagingAncestry")),
      });
      assertCommandRequirements(context, requirements, modes, capabilities);
    } catch (error) {
      context.signal.throwIfAborted();
      if (!["ENOENT", "ENOTDIR"].includes((error as { code?: string }).code ?? "")) throw error;
    }
  }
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

export function requiredFileInput(
  context: CommandContext, requirements: readonly CommandFileSystemRequirement[], mode: string, file: string, maxBytes: number,
): ByteSource {
  if (context.fs.fuse) return requiredFileInputSlow(context, requirements, mode, file, maxBytes);
  if (maxBytes === Infinity && (context.inputBudget?.maxBytes ?? Infinity) === Infinity) {
    const fastMemFs = (context as {
      _fastMemoryBackingFs?: FileSystem;
      _chargeFastFsOp?: () => void;
    })._fastMemoryBackingFs;
    if (
      fastMemFs !== undefined &&
      fastMemFs.capabilitiesFor === undefined &&
      !Object.prototype.hasOwnProperty.call(fastMemFs, "readStream") &&
      !Object.prototype.hasOwnProperty.call(fastMemFs, "readFile")
    ) {
      const path = pathOf(context, file);
      if (path !== "/dev" && !path.startsWith("/dev/")) {
        let bytes: Uint8Array | undefined;
        try {
          bytes = tryReadMemoryFileViewSync(fastMemFs, path, undefined, context.signal);
        } catch {
          // Fall through to normal path so errors are reported via the stream consumer.
        }
        if (bytes !== undefined) {
          context.inputBudget?.check(bytes.byteLength);
          (context as { _chargeFastFsOp?: () => void })._chargeFastFsOp?.();
          return createSyncSingleChunkByteSource(bytes, context.signal);
        }
      }
    }
    const path = pathOf(context, file);
    const backing = getRuntimeBackingFileSystem(context.fs);
    if (
      backing !== undefined &&
      backing.capabilitiesFor === undefined &&
      path !== "/dev" &&
      !path.startsWith("/dev/") &&
      context.fs.readStream &&
      context.fs.capabilities.streamingRead !== false &&
      Object.getPrototypeOf(backing)?.constructor?.name === "MemoryFileSystem" &&
      !Object.prototype.hasOwnProperty.call(backing, "readStream")
    ) {
      assertCommandRequirements(context, requirements, [mode]);
      return context.fs.readStream(path, { signal: context.signal });
    }
  }
  return requiredFileInputSlow(context, requirements, mode, file, maxBytes);
}

async function* requiredFileInputSlow(
  context: CommandContext, requirements: readonly CommandFileSystemRequirement[], mode: string, file: string, maxBytes: number,
): ByteSource {
  assertCommandRequirements(context, requirements, [mode]);
  const path = pathOf(context, file);
  let capabilities = context.fs.capabilities;
  if (context.fs.capabilitiesFor) {
    const backing = getRuntimeBackingFileSystem(context.fs);
    if (backing === undefined || backing.capabilitiesFor !== undefined || tryResolveMemoryDevicePath(backing, path) === undefined) {
      capabilities = await context.fs.capabilitiesFor(path, { signal: context.signal });
      assertCommandRequirements(context, requirements, [mode], capabilities);
    }
  }
  const native = context.fs.fuse;
  if (native || context.fs.readStream && capabilities.streamingRead !== false && context.fs.capabilities.streamingRead !== false) {
    let emitted = false;
    let reading = true;
    let bytes = 0;
    try {
      const source = native ? input(context, file) : context.fs.readStream!(path, { signal: context.signal });
      for await (const chunk of readBytes(source, context.signal)) {
        reading = false;
        context.inputBudget?.check(bytes + chunk.byteLength);
        if (chunk.byteLength > maxBytes - bytes) throw new FsError("EFBIG", { syscall: "read", path, message: "input file byte limit exceeded" });
        bytes += chunk.byteLength;
        if (chunk.byteLength) emitted = true;
        yield chunk;
        reading = true;
      }
      return;
    } catch (error) {
      context.signal.throwIfAborted();
      if (native || !reading || emitted || !(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
    }
  }
  let bytes = 0;
  for await (const chunk of readFileStream(context.fs, path, { signal: context.signal, skipStream: true })) {
    context.inputBudget?.check(bytes + chunk.byteLength);
    if (chunk.byteLength > maxBytes - bytes) throw new FsError("EFBIG", { syscall: "read", path, message: "input file byte limit exceeded" });
    bytes += chunk.byteLength;
    yield chunk;
  }
}
