import type { FileDescriptor, FileStat } from "../../src/contracts/filesystem.js";
import { MemoryFileSystem } from "../../src/fs/memory/index.js";
import { PythonFileSystem, PythonStatTranslator } from "../../src/python/index.js";

/** Drive the unchanged canonical memory cases through the Python RPC descriptor surface. */
export function pythonDescriptorFixture(options?: ConstructorParameters<typeof MemoryFileSystem>[0]): MemoryFileSystem {
  const fs = new MemoryFileSystem(options);
  const service = new PythonFileSystem(fs.fuse!, { cwd: "/" });
  const metadata = new PythonStatTranslator();
  fs.open = async (path, options): Promise<FileDescriptor> => {
    const flags = (options.access === "readwrite" ? 2 : options.access === "write" ? 1 : 0)
      | (options.creation === "exclusive" ? 192 : options.creation === "ifMissing" ? 64 : 0)
      | (options.truncate ? 512 : 0) | (options.append ? 1024 : 0);
    const id = await service.dispatch({ op: "open", args: [path, flags, options.mode] }) as number;
    const info = await service.dispatch({ op: "fileInfo", args: [id] }) as { seekable: boolean };
    const capabilities = { positionedRead: info.seekable && options.access !== "write", positionedWrite: info.seekable && options.access !== "read" && !options.append, truncate: true, synchronization: "volatile" as const };
    let closing: Promise<void> | undefined;
    return {
      capabilities,
      stat: async () => metadata.translate(await service.dispatch({ op: "fstat", args: [id] }) as Parameters<typeof metadata.translate>[0]) as FileStat,
      read: async (buffer, position) => {
        const data = await service.dispatch({ op: "read", args: [id, buffer.length, position] }) as Uint8Array;
        buffer.set(data);
        return data.length;
      },
      write: async (buffer, position) => await service.dispatch({ op: "write", args: [id, buffer, position] }) as number,
      truncate: async length => { await service.dispatch({ op: "ftruncate", args: [id, length] }); },
      sync: async dataOnly => { await service.dispatch({ op: "sync", args: [id, dataOnly] }); },
      close: () => closing ??= service.dispatch({ op: "close", args: [id] }).then(() => {}),
    };
  };
  return fs;
}
