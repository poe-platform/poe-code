import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";

export async function openDefaultFileSystem(_root: string): Promise<FuseFileSystem> {
  throw new Error("Prompt document resolution requires an injected filesystem in this runtime.");
}
