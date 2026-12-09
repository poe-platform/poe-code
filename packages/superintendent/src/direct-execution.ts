import { realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { posixPath as path, type FuseFileSystem } from "@poe-code/safe-fs";
import { openDefaultFileSystem, defaultCwd } from "#superintendent-filesystem";

export async function isDirectExecution(
  moduleUrl: string,
  argv: string[],
  fs?: FuseFileSystem
): Promise<boolean> {
  const entryPoint = argv[1];
  if (typeof entryPoint !== "string" || entryPoint.length === 0) return false;

  try {
    const url = new URL(moduleUrl);
    if (url.protocol !== "file:" || (url.hostname && url.hostname !== "localhost")) return false;
    if (url.pathname.toLowerCase().includes("%2f")) return false;
    const modulePath = decodeURIComponent(url.pathname);
    const provider = fs ?? (await openDefaultFileSystem("/"));
    try {
      const [resolvedEntryPoint, resolvedModulePath] = await Promise.all([
        realpathFusePath(provider, path.resolve(defaultCwd(), entryPoint)),
        realpathFusePath(provider, modulePath)
      ]);
      return resolvedEntryPoint === resolvedModulePath;
    } finally {
      if (!fs) await provider.destroy();
    }
  } catch {
    return false;
  }
}
