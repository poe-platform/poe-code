import { createDeviceFuseFileSystem, createProjectedFuseFileSystem, FsError } from "@poe-code/safe-fs/runtime-core";
import type { FuseDescriptorSource, FuseFileSystem, FuseStat } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry } from "../contracts/index.js";

export function createExecutableFileSystem(backing: FuseFileSystem, commands: CommandRegistry, providedDevices: boolean): FuseFileSystem {
  const interpreters = new Map(["bash", "sh", "zsh"].map(name => [name, {}]));
  const stat: FuseStat = { type: "file", mode: 0o100555, size: 0n, allocatedBytes: 0n, nlink: 1n, uid: 0, gid: 0, atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n };
  const get = (name: string): FuseDescriptorSource | undefined => {
    const identity = commands.get(name) ?? interpreters.get(name);
    if (!identity || name === "." || name === "..") return undefined;
    return {
      identity,
      async getattr() { return stat; },
      async access(mask) { if (mask & 2) throw new FsError("EROFS"); },
      async open(options = {}) {
        if (options.access !== undefined && options.access !== "read" || options.writeOperation !== undefined) throw new FsError("EROFS");
        if (options.synchronization !== undefined) throw new FsError("ENOTSUP");
        return {
          async getattr() { return stat; },
          async fileInfo() { return { seekable: true, wholeFile: true }; },
          async seekEnd() { return 0n; },
          async read() { return new Uint8Array(); },
          async release() {},
        };
      },
    };
  };
  const names = () => [...commands.list().map(command => command.name), ...interpreters.keys()].filter(name => name !== "." && name !== "..");
  let definitions: ReturnType<CommandRegistry["list"]> = [], revision = {};
  const metadataRevision = () => {
    if (commands.get !== CommandRegistry.prototype.get || commands.has !== CommandRegistry.prototype.has || commands.list !== CommandRegistry.prototype.list) return undefined;
    const current = commands.list();
    if (current.length !== definitions.length || current.some((command, index) => command !== definitions[index])) {
      definitions = current;
      revision = {};
    }
    return revision;
  };
  const projected = createProjectedFuseFileSystem(backing, ["/bin", "/usr/bin"].map(path => ({ path, get, names })), metadataRevision);
  if (providedDevices) return projected;
  const view = createDeviceFuseFileSystem(projected);
  const destroy = view.destroy.bind(view);
  let disposal: Promise<void> | undefined;
  view.destroy = () => disposal ??= (async () => {
    try { await destroy(); } finally { await projected.destroy(); }
  })();
  return view;
}
