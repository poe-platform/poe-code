import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { spawn } from "@poe-code/agent-spawn";

export interface MemoryRuntime {
  fs?: FuseFileSystem;
  signal?: AbortSignal;
  spawn?: (...args: Parameters<typeof spawn>) => ReturnType<typeof spawn>;
  countTokens?: (text: string) => number;
}
