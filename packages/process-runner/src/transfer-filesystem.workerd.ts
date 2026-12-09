import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
export async function openDefaultFileSystem(_root: string): Promise<FuseFileSystem> { throw new Error("Workspace transfer requires an injected filesystem in Workers."); }
