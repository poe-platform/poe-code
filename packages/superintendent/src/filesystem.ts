import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";

export interface SuperintendentCommandRuntime {
  fs: FuseFileSystem;
  cwd: string;
  homeDir: string;
  env?: Record<string, string | undefined>;
}
