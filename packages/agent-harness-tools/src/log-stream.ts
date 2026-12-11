import {
  readFuseFile,
  readFuseFileStream,
  resolveFusePath,
  statFusePath
} from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem, FuseStat, ResolvedFusePath } from "@poe-platform/safe-fs/contracts";
import { openDefaultFileSystem } from "#harness-tools-filesystem";
import { hasOwnErrorCode } from "./error-codes.js";
import type { LogChunk } from "./execution-env.js";

const JOB_DIR = "/tmp/poe-jobs";
const POLL_INTERVAL_MS = 250;

export interface LogStreamEnv {
  fs?: FuseFileSystem;
  watch?: (path: string, listener: () => void) => { close(): void };
}

export function wrapForLogTee(argv: string[], jobId: string): string[] {
  assertSafeJobId(jobId);

  if (argv.length === 0) {
    throw new Error("wrapForLogTee requires argv to contain at least one argument");
  }

  const command = argv.map(shellQuote).join(" ");
  const logFile = shellQuote(jobLogPath(jobId));
  const exitFile = shellQuote(jobExitPath(jobId));
  const exitTmpFile = shellQuote(`${jobExitPath(jobId)}.tmp`);
  const safetyChecks = [
    `test ! -L ${shellQuote(JOB_DIR)}`,
    `test ! -L ${logFile}`,
    `test ! -L ${exitFile}`,
    `test ! -L ${exitTmpFile}`
  ].join(" && ");
  const script = [
    `mkdir -p ${shellQuote(JOB_DIR)}`,
    safetyChecks,
    `({ (${command}); echo $? > ${exitTmpFile}; } 2>&1 | tee ${logFile}; mv ${exitTmpFile} ${exitFile})`
  ].join(" && ");

  return ["sh", "-c", script];
}

export async function* streamLogFile(
  env: LogStreamEnv,
  jobId: string,
  opts: { sinceByte?: number; since?: Date; follow?: boolean }
): AsyncIterable<LogChunk> {
  assertSafeJobId(jobId);

  const fs = env.fs ?? (await openDefaultFileSystem("/"));
  let failed = false;
  try {
    const file = jobLogPath(jobId);
    let byteOffset =
      opts.sinceByte ?? (opts.since === undefined ? 0 : await readCurrentByteLength(fs, file));
    let pendingBytes: Uint8Array = new Uint8Array(0);
    let pendingByteOffset = byteOffset;

    while (true) {
      if (opts.since !== undefined && !(await wasModifiedSince(fs, file, opts.since))) {
        await waitForLogChange(env.watch, file);
        continue;
      }

      const result = await readLogChunk(fs, file, byteOffset);
      if (result !== null) {
        const combined = new Uint8Array(pendingBytes.length + result.bytes.length);
        combined.set(pendingBytes);
        combined.set(result.bytes, pendingBytes.length);
        const completeLength = completeUtf8PrefixLength(combined);
        byteOffset = result.nextByteOffset;
        pendingBytes = combined.subarray(completeLength);
        const data = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
          combined.subarray(0, completeLength)
        );
        if (data.length > 0) {
          yield { byteOffset: pendingByteOffset, data };
          pendingByteOffset += completeLength;
        }
        continue;
      }

      if ((await readTextFileIfExists(fs, jobExitPath(jobId))) !== null) {
        return;
      }

      if (opts.follow === false) {
        return;
      }

      await waitForLogChange(env.watch, file);
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!env.fs) {
      await fs.destroy().catch((error) => {
        if (!failed) throw error;
      });
    }
  }
}

async function readCurrentByteLength(fs: FuseFileSystem, file: string): Promise<number> {
  const stat = await statManagedFile(fs, file);
  if (stat === null) return 0;
  const size = Number(stat.size);
  if (!Number.isSafeInteger(size) || size < 0)
    throw new RangeError("Log size exceeds supported byte offsets.");
  return size;
}

async function wasModifiedSince(fs: FuseFileSystem, file: string, since: Date): Promise<boolean> {
  const stat = await statManagedFile(fs, file);
  return (
    stat !== null &&
    (stat.mtimeNs === undefined || stat.mtimeNs >= BigInt(since.getTime()) * 1_000_000n)
  );
}

export async function waitForExit(
  env: LogStreamEnv,
  jobId: string,
  opts: { signal?: AbortSignal } = {}
): Promise<{ exitCode: number }> {
  assertSafeJobId(jobId);

  const fs = env.fs ?? (await openDefaultFileSystem("/"));
  let failed = false;
  try {
    const file = jobExitPath(jobId);

    while (true) {
      throwIfAborted(opts.signal);
      const contents = await readTextFileIfExists(fs, file, opts.signal);
      if (contents !== null) {
        const text = contents.trim();
        if (!isDecimalExitCode(text)) {
          throw new Error(`Invalid exit code in ${file}: ${contents}`);
        }
        return { exitCode: Number(text) };
      }

      await sleep(POLL_INTERVAL_MS, opts.signal);
    }
  } catch (error) {
    failed = true;
    throwIfAborted(opts.signal);
    throw error;
  } finally {
    if (!env.fs) {
      await fs.destroy().catch((error) => {
        if (!failed) throw error;
      });
    }
  }
}

function isDecimalExitCode(value: string): boolean {
  return value === "0" || /^[1-9][0-9]*$/.test(value);
}

function jobLogPath(jobId: string): string {
  return `${JOB_DIR}/${jobId}.log`;
}

function jobExitPath(jobId: string): string {
  return `${JOB_DIR}/${jobId}.exit`;
}

function assertSafeJobId(jobId: string): void {
  if (
    jobId.length === 0 ||
    jobId === "." ||
    jobId === ".." ||
    jobId.includes("/") ||
    jobId.includes("\\") ||
    jobId.includes("\0")
  ) {
    throw new Error(`Invalid job id "${jobId}". Job ids must be single filename components.`);
  }
}

async function readLogChunk(
  fs: FuseFileSystem,
  file: string,
  byteOffset: number
): Promise<{ bytes: Uint8Array; nextByteOffset: number } | null> {
  const contents = await readFileIfExists(fs, file, byteOffset);
  if (contents === null || contents.byteLength === 0) return null;
  return { bytes: contents, nextByteOffset: byteOffset + contents.byteLength };
}

async function readTextFileIfExists(
  fs: FuseFileSystem,
  file: string,
  signal?: AbortSignal
): Promise<string | null> {
  const contents = await readFileIfExists(fs, file, undefined, signal);
  return contents === null ? null : new TextDecoder("utf-8", { ignoreBOM: true }).decode(contents);
}

async function managedDirectory(
  fs: FuseFileSystem,
  signal?: AbortSignal
): Promise<ResolvedFusePath> {
  const root = await resolveFusePath(fs, JOB_DIR, {
    followFinal: false,
    ...(signal === undefined ? {} : { signal })
  });
  if (root.attr.type === "symlink") {
    try {
      throw new Error("Managed job directory must not be a symbolic link.");
    } finally {
      await root.forget().catch(() => {});
    }
  }
  return root;
}

async function readFileIfExists(
  fs: FuseFileSystem,
  file: string,
  start?: number,
  signal?: AbortSignal
): Promise<Uint8Array | null> {
  let root: ResolvedFusePath | undefined;
  let failed = false;
  try {
    root = await managedDirectory(fs, signal);
    const relative = file.slice(JOB_DIR.length);
    const options = { root: root.ino, noFollow: true, ...(signal === undefined ? {} : { signal }) };
    if (start === undefined) return await readFuseFile(fs, relative, options);
    // Retire the iterator after one bounded chunk; the consumer controls the
    // next pull and completed prefixes are never reread.
    for await (const chunk of readFuseFileStream(fs, relative, { ...options, start })) return chunk;
    return new Uint8Array();
  } catch (error) {
    failed = true;
    if (hasOwnErrorCode(error, "ENOENT")) return null;
    if (hasOwnErrorCode(error, "ELOOP"))
      throw new Error("Managed job file must not be a symbolic link.", { cause: error });
    throw error;
  } finally {
    await root?.forget().catch((error) => {
      if (!failed) throw error;
    });
  }
}

async function statManagedFile(fs: FuseFileSystem, file: string): Promise<FuseStat | null> {
  let root: ResolvedFusePath | undefined;
  let failed = false;
  try {
    root = await managedDirectory(fs);
    const stat = await statFusePath(fs, file.slice(JOB_DIR.length), {
      root: root.ino,
      followFinal: false
    });
    if (stat.type === "symlink") throw new Error("Managed job file must not be a symbolic link.");
    return stat;
  } catch (error) {
    failed = true;
    if (hasOwnErrorCode(error, "ENOENT")) return null;
    throw error;
  } finally {
    await root?.forget().catch((error) => {
      if (!failed) throw error;
    });
  }
}

function completeUtf8PrefixLength(contents: Uint8Array): number {
  if (contents.length === 0) {
    return 0;
  }

  let leadIndex = contents.length - 1;
  while (leadIndex >= 0 && isUtf8ContinuationByte(contents[leadIndex]!)) {
    leadIndex -= 1;
  }

  if (leadIndex < 0) {
    return contents.length;
  }

  const expectedLength = utf8SequenceLength(contents[leadIndex]!);
  if (expectedLength === 0) {
    return contents.length;
  }

  const availableLength = contents.length - leadIndex;
  return availableLength < expectedLength ? leadIndex : contents.length;
}

function isUtf8ContinuationByte(byte: number): boolean {
  return byte >= 0x80 && byte <= 0xbf;
}

function utf8SequenceLength(byte: number): number {
  if (byte >= 0xc2 && byte <= 0xdf) {
    return 2;
  }
  if (byte >= 0xe0 && byte <= 0xef) {
    return 3;
  }
  if (byte >= 0xf0 && byte <= 0xf4) {
    return 4;
  }
  return 0;
}

async function waitForLogChange(watch: LogStreamEnv["watch"], file: string): Promise<void> {
  if (typeof watch !== "function") {
    await sleep(POLL_INTERVAL_MS);
    return;
  }

  await new Promise<void>((resolve) => {
    let watcher: { close(): void } | null = null;
    let settled = false;
    const timer = setTimeout(done, POLL_INTERVAL_MS);

    function done(): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      watcher?.close();
      resolve();
    }

    try {
      watcher = watch(file, done);
      if (settled) watcher.close();
    } catch {
      done();
    }
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const abort = () => {
      if (timer !== null) {
        clearTimeout(timer);
      }
      reject(new Error("waitForExit aborted."));
    };

    if (signal?.aborted) {
      abort();
      return;
    }

    timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error("waitForExit aborted.");
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
