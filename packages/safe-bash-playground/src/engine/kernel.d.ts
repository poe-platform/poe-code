declare module "virtual:safe-bash-kernel" {
  // The browser build resolves command contracts from its installed shell runtime.
  export function createFalstadCommands(options?: import("safe-bash-command-falstad").FalstadCommandsOptions): ReturnType<typeof import("@poe-platform/safe-bash").createAgentCommands>;
  export { createFilesystemHost, createFilesystemClient, encodeWorkerFailure, decodeWorkerFailure } from "@poe-platform/safe-bash/worker-filesystem";
  export {
    createMemoryFuseFileSystem,
    createQuotaFuseFileSystem,
    mkdirFusePath,
    writeFuseFile,
    readFuseFile,
    readFuseDirectory,
    statFusePath,
    realpathFusePath,
    removeFusePath,
    readBytes,
    FsError
  } from "@poe-code/safe-fs/core";
  import { Shell as NativeShell } from "@poe-platform/safe-bash";
  import type {
    ShellExecOptions as NativeShellExecOptions,
    ShellResult
  } from "@poe-platform/safe-bash";
  export interface RootShellState {
    readonly cwd: string;
  }
  export interface ShellExecOptions extends NativeShellExecOptions {
    readonly onRootState?: (state: Readonly<RootShellState>) => void;
    readonly onCwd?: (cwd: string) => void;
  }
  export class Shell extends NativeShell {
    exec(source: string, options?: ShellExecOptions): Promise<ShellResult>;
  }
  export { createAgentCommands } from "@poe-platform/safe-bash";
  export { createNodeRegexProvider as createWorkerRegexProvider } from "@poe-platform/safe-bash/node";
}
