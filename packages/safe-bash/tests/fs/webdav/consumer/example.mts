import { createWebDavFuseFileSystem, type FuseFileSystem, type FsOptions, type WebDavFetch } from "@poe-platform/safe-bash";
import { registerFuseIdentity, resolveFuseIdentity } from "@poe-platform/safe-fs/core";

/** The serving host owns these resource IDs and retains their backing inodes. */
export type BackingResolver = (resource: object | string, options: FsOptions)
  => ReturnType<typeof resolveFuseIdentity>;

export function applicationWebDav(baseUrl: string, fetch: WebDavFetch, resolveBacking: BackingResolver): FuseFileSystem {
  const core = createWebDavFuseFileSystem({ baseUrl, fetch, requestStreamSupport: "native", overwritePolicy: "etag" });
  const filesystem = { ...core };
  registerFuseIdentity(filesystem, async (ino, options) => {
    const resource = await resolveFuseIdentity(core, ino, options);
    options.signal?.throwIfAborted();
    return resource ? resolveBacking(resource.node, options) : undefined;
  });
  return filesystem;
}
