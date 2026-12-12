import { realpathFusePath } from "@poe-platform/safe-fs/runtime-core";
import { posixPath as path, type FuseFileSystem } from "@poe-platform/safe-fs";
import { openDefaultFileSystem, defaultCwd } from "#superintendent-filesystem";

export async function isDirectExecution(
  moduleUrl: string,
  argv: string[],
  fs?: FuseFileSystem
): Promise<boolean> {
  const entryPoint = argv[1];
  if (typeof entryPoint !== "string" || entryPoint.length === 0) return false;

  let provider: FuseFileSystem | undefined;
  let failed = true;
  try {
    const url = new URL(moduleUrl);
    if (url.protocol !== "file:" || (url.hostname && url.hostname !== "localhost")) return false;
    if (url.pathname.toLowerCase().includes("%2f")) return false;
    const modulePath = decodeURIComponent(url.pathname);
    provider = fs ?? (await openDefaultFileSystem("/"));
    const resolvedEntryPoint = await realpathFusePath(
      provider,
      path.resolve(defaultCwd(), entryPoint)
    );
    const resolvedModulePath = await realpathFusePath(provider, modulePath);
    failed = false;
    return resolvedEntryPoint === resolvedModulePath;
  } catch {
    return false;
  } finally {
    if (!fs && provider)
      await provider.destroy().catch((error) => {
        if (!failed) throw error;
      });
  }
}
