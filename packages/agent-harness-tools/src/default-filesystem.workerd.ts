import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
export async function openDefaultFileSystem(_root: string): Promise<FuseFileSystem> {
  throw new Error("Harness tools require an injected filesystem in this runtime.");
}
