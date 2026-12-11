import { readFuseFile, type FuseFileSystem } from "@poe-platform/safe-fs/core";
import { openHostSourceFileSystem } from "#safe-js-platform";

/** Borrow supplied storage; own host storage only for the admitted operation. */
export async function withFileSystem<T>(
  adapter: FuseFileSystem | undefined,
  operation: (fs: FuseFileSystem) => Promise<T>
): Promise<T> {
  const fs = adapter ?? await openHostSourceFileSystem();
  let result!: T;
  let failure: { reason: unknown } | undefined;
  try { result = await operation(fs); }
  catch (reason) { failure = { reason }; }
  if (adapter === undefined) {
    try { await fs.destroy(); }
    catch (reason) { failure ??= { reason }; }
  }
  if (failure) throw failure.reason;
  return result;
}

export async function readTextFile(fs: FuseFileSystem, filepath: string): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, filepath));
}
