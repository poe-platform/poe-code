import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/core";

type FileOperations = Pick<FuseFileSystem, "read" | "release"> & { write: NonNullable<FuseFileSystem["write"]> };

/** Inject faults and accounting only into anonymous files acquired after installation. */
export function observeAnonymousFiles(fs: FuseFileSystem, observe: (operations: FileOperations) => FileOperations): void {
  const create = fs.createAnonymous!.bind(fs);
  const operations = { read: fs.read.bind(fs), write: fs.write!.bind(fs), release: fs.release.bind(fs) };
  const handles = new Map<FuseFileHandle, FileOperations>();
  fs.createAnonymous = async (...args) => {
    const file = await create(...args);
    handles.set(file.fh, observe(operations));
    return file;
  };
  fs.read = (...args) => (handles.get(args[1]) ?? operations).read(...args);
  fs.write = (...args) => (handles.get(args[1]) ?? operations).write(...args);
  fs.release = async (...args) => {
    try { await (handles.get(args[1]) ?? operations).release(...args); }
    finally { handles.delete(args[1]); }
  };
}
