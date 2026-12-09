import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
export async function openDefaultFileSystem(): Promise<FuseFileSystem> {
  throw new Error("Experiments require an injected filesystem in Workers.");
}
export const hostCwd = (): string => "/";
export const hostEnv = (): Record<string, string | undefined> => ({});
