import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
export declare function globFiles(options: {
  pattern: string;
  cwd: string;
  fs?: FuseFileSystem;
}): Promise<string[]>;
