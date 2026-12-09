import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
export async function openDefaultFileSystem(): Promise<FuseFileSystem> {
  throw new Error("Ralph requires an injected filesystem in Workers.");
}
