import { randomUUID } from "node:crypto";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";
import { openFuseFile, resolveFuseParent } from "@poe-platform/safe-fs/runtime-core";
import { BytePath, type FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { hasOwnErrorCode } from "./errors.js";

export async function withLauncherFileSystem<T>(borrowed: FuseFileSystem | undefined, operation: (fs: FuseFileSystem) => Promise<T>): Promise<T> {
  const fs = borrowed ?? await openRealFuseFileSystem("/");
  let failed = false;
  try { return await operation(fs); }
  catch (error) { failed = true; throw error; }
  finally { if (!borrowed) await fs.destroy().catch(error => { if (!failed) throw error; }); }
}

export async function writeManagedFile(fs: FuseFileSystem, filePath: string, content: string): Promise<void> {
  const parent = await resolveFuseParent(fs, filePath);
  try {
    const bytes = new TextEncoder().encode(content);
    for (let attempt = 0; ; attempt++) {
      const temporary = new TextEncoder().encode(`${new TextDecoder().decode(parent.name)}.${process.pid}.${randomUUID()}.tmp`);
      let file: Awaited<ReturnType<typeof openFuseFile>> | undefined;
      let failed = false;
      try {
        file = await openFuseFile(fs, new BytePath(temporary), { root: parent.ino, flag: "wx",
          ...((await fs.getattr(parent.ino)).treeCleanup === true ? { ownCleanup: true } : {}) });
        let offset = 0;
        while (offset < bytes.length) {
          const chunk = bytes.subarray(offset, offset + 65536);
          const count = await fs.write!(file.ino, file.fh, BigInt(offset), chunk);
          if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new Error("Invalid managed file write count");
          offset += count;
        }
        await fs.flush?.(file.ino, file.fh);
        await file.release();
        await fs.rename!(parent.ino, temporary, parent.ino, parent.name);
        return;
      } catch (error) {
        failed = true;
        await file?.cleanup?.remove().catch(() => undefined);
        if (!file && hasOwnErrorCode(error, "EEXIST") && attempt < 2) continue;
        throw error;
      } finally {
        await file?.release().catch(error => { if (!failed) throw error; });
        await file?.cleanup?.close().catch(error => { if (!failed) throw error; });
      }
    }
  } finally { await parent.forget(); }
}
