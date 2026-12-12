import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
export async function openDefaultFileSystem(_root: string): Promise<FuseFileSystem> {
  throw new Error("Superintendent requires an injected filesystem in Workers.");
}
export function defaultCwd(): string {
  return "/";
}
export function defaultHome(): string {
  return "/";
}
