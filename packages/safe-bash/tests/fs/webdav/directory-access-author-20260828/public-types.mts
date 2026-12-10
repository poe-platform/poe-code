import { createWebDavFuseFileSystem, createReadOnlyFuseFileSystem, accessFusePath } from "@poe-platform/safe-bash";
import type { FuseFileSystem, FsOptions } from "@poe-platform/safe-bash";
import { createWebDavFuseFileSystem as SubpathWebDav } from "@poe-platform/safe-bash/fs/webdav";
import type { WebDavFuseOptions, WebDavFetch } from "@poe-platform/safe-bash/fs/webdav";

const fetch: WebDavFetch = async (_url, _init) => new Response(null, { status: 403 });
const options: WebDavFuseOptions = { baseUrl: "https://types.invalid/dav/", fetch };
const filesystem: FuseFileSystem = createWebDavFuseFileSystem(options);
const subpath: FuseFileSystem = SubpathWebDav(options);
const readonly: FuseFileSystem = createReadOnlyFuseFileSystem(filesystem);
const signalOptions: FsOptions = { signal: new AbortController().signal };
const modeOne: Promise<void> = accessFusePath(filesystem, "/folder", 1, signalOptions);
const modeFive: Promise<void> = accessFusePath(readonly, "/folder", 5);
const omitted: Promise<void> = accessFusePath(subpath, "/folder");
void [modeOne, modeFive, omitted];

// @ts-expect-error No public navigation option is added.
const invented: WebDavFuseOptions = { ...options, virtualTraversal: true };
// @ts-expect-error No private path cap becomes a public option.
const privateLimit: WebDavFuseOptions = { ...options, maxDirectoryAccessPathBytes: 65536 };
// @ts-expect-error The existing FsOptions signal remains a real AbortSignal.
const badSignal: FsOptions = { signal: "abort" };
// @ts-expect-error exactOptionalPropertyTypes is unchanged.
const explicitUndefined: FsOptions = { signal: undefined };
void [invented, privateLimit, badSignal, explicitUndefined];
