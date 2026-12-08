import type { FuseFileSystem, NodeFsBridgeOptions } from "@poe-code/safe-fs";

export type { NodeFsBridgeFileSystem, NodeFsBridgeOptions, NodeFsImplementation as SafeJsFsImplementation } from "@poe-code/safe-fs";

export function makeSafeJsFsModule<Module>(
  makeFsModule: (options: { adapter: FuseFileSystem } & NodeFsBridgeOptions) => Module,
  fs: FuseFileSystem,
  options: NodeFsBridgeOptions = {},
): Module {
  return makeFsModule({ adapter: fs, ...options });
}
