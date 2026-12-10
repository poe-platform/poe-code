import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Shell, standardCommands, createMemoryFuseFileSystem, createMountFuseFileSystem } from "@poe-platform/safe-bash";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";
import { registerFuseIdentity, resolveFuseIdentity } from "@poe-platform/safe-fs/core";
import type { FsOptions } from "@poe-platform/safe-bash";
import { createWebDavFuseFileSystem } from "@poe-platform/safe-bash/fs/webdav";
import { createHttpsFetch, type WireObservation } from "./https.mjs";

export interface LiteralConfiguration {
  readonly baseUrl: string;
  readonly aliasUrl: string;
  readonly serverRoot: string;
  readonly caFile: string;
  readonly authorization: string;
}

/** Only a serving host that retains each advertised DAV resource can supply this.
 * Stock Apache/WsgiDAV configuration supplies no cross-store identity authority. */
export type ServingHostAuthority = (resource: object | string, options: FsOptions)
  => ReturnType<typeof resolveFuseIdentity>;

export async function createApplication(config: LiteralConfiguration, events: WireObservation[] = [], resolveBacking?: ServingHostAuthority) {
  const native = await openRealFuseFileSystem(config.serverRoot);
  const fetch = createHttpsFetch(new URL(config.baseUrl).origin, await readFile(config.caFile), events);
  const common = { fetch, headers: { Authorization: config.authorization }, timeoutMs: 5000 };
  const cores = [
    createWebDavFuseFileSystem({ ...common, baseUrl: config.baseUrl }),
    createWebDavFuseFileSystem({ ...common, baseUrl: config.aliasUrl }),
    createWebDavFuseFileSystem({ ...common, baseUrl: config.baseUrl, overwritePolicy: "etag" }),
  ] as const;
  const [dav, alias, etag] = cores.map(core => {
    if (!resolveBacking) return core;
    const view = { ...core };
    registerFuseIdentity(view, async (ino, options) => {
      const identity = await resolveFuseIdentity(core, ino, options);
      return identity ? resolveBacking(identity.node, options) : undefined;
    });
    return view;
  }) as [typeof native, typeof native, typeof native];
  const memory = createMemoryFuseFileSystem();
  const mounted = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/dav", core: dav, readOnly: false }, { path: "/native", core: native, readOnly: false }, { path: "/alias", core: alias, readOnly: false }]);
  const shell = new Shell({ fs: mounted }).use(standardCommands());
  const dispose = async () => {
    await shell.dispose(); await mounted.destroy();
    await Promise.all(cores.map(core => core.destroy())); await memory.destroy(); await native.destroy();
  };
  return { dav, alias, etag, native, mounted, shell, fetch, dispose,
    identityAuthority: resolveBacking ? "serving-host-retained" : "unavailable" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config: LiteralConfiguration = JSON.parse(await readFile(process.argv[2]!, "utf8"));
  const app = await createApplication(config);
  const { shell } = app;
  const result = await shell.exec("printf 'hello WebDAV\\n' | cat > /dav/public-example.txt; cp /dav/public-example.txt /native/public-copy.txt; cat /dav/public-copy.txt");
  process.stdout.write(JSON.stringify(result));
  if (result.exitCode !== 0 || result.stdout !== "hello WebDAV\n") process.exitCode = 1;
  await app.dispose();
}
