import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";

export async function openDefaultFileSystem(_root: string): Promise<FuseFileSystem> {
  throw new Error("Prompt document resolution requires an injected filesystem in this runtime.");
}
