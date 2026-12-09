import type { FuseFileSystem } from "@poe-code/safe-fs/core";
import { openHostSourceFileSystem } from "#safe-js-platform";

/** Borrow supplied storage; own host storage only for the admitted operation. */
export async function withFileSystem<T>(
  adapter: FuseFileSystem | undefined,
  operation: (fs: FuseFileSystem) => Promise<T>
): Promise<T> {
  const fs = adapter ?? await openHostSourceFileSystem();
  let failed = false;
  try { return await operation(fs); }
  catch (error) { failed = true; throw error; }
  finally {
    if (adapter === undefined) {
      try { await fs.destroy(); }
      catch (error) { if (!failed) await Promise.reject(error); }
    }
  }
}
