import { rmdirFusePath } from "@poe-platform/safe-bash";
import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { FsError, createWebDavFuseFileSystem as RootWebDav } from "@poe-platform/safe-bash";
import type { WebDavAtomicEmptyDirectoryBinding as RootBinding } from "@poe-platform/safe-bash";
import { createWebDavFuseFileSystem } from "@poe-platform/safe-bash/fs/webdav";
import type { WebDavAtomicEmptyDirectoryBinding, WebDavAtomicEmptyDirectoryRequest, WebDavAtomicEmptyDirectoryResult } from "@poe-platform/safe-bash/fs/webdav";

const ownPackage = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8")) as { name: string };
assert.notEqual(ownPackage.name, "@poe-platform/safe-bash");
assert.equal(RootWebDav, createWebDavFuseFileSystem);
const namespaceUrl = "https://consumer.invalid/dav/";
let calls = 0;
let exists = true;
const methods: string[] = [];
const removeEmptyDirectory = async (request: WebDavAtomicEmptyDirectoryRequest): Promise<WebDavAtomicEmptyDirectoryResult> => {
  assert.equal(Object.isFrozen(request), true);
  assert.equal(request.path, "/empty");
  assert.equal(request.namespaceUrl, namespaceUrl);
  calls++;
  exists = false;
  return { operation: request.operation, namespaceUrl, path: request.path, outcome: "removed" };
};
const binding: WebDavAtomicEmptyDirectoryBinding = { namespaceUrl, removeEmptyDirectory };
const rootBinding: RootBinding = binding;
const fetch = async (url: string, init: RequestInit): Promise<Response> => {
  assert.equal(new URL(url).pathname.replace(/\/$/u, ""), "/dav/empty");
  assert.equal(init.method, "PROPFIND");
  methods.push(init.method);
  if (!exists) return new Response(null, { status: 404 });
  return new Response('<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/empty/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>', { status: 207 });
};
const configured = createWebDavFuseFileSystem({ baseUrl: namespaceUrl, fetch, atomicEmptyDirectory: rootBinding });
await rmdirFusePath(configured, "//empty/./");
assert.equal(exists, false);
assert.equal(calls, 1);
assert.deepEqual(methods, ["PROPFIND"]);
exists = true;
const stock = createWebDavFuseFileSystem({ baseUrl: namespaceUrl, fetch });
await assert.rejects(rmdirFusePath(stock, "/empty"),
  (error: unknown) => error instanceof FsError && error.code === "ENOTSUP");
assert.equal(exists, true);
const modules = [];
for (const specifier of ["@poe-platform/safe-bash", "@poe-platform/safe-bash/fs/webdav"]) {
  const resolved = import.meta.resolve(specifier);
  const actualPath = await realpath(fileURLToPath(resolved));
  assert.ok(actualPath.includes("/consumer/node_modules/@poe-platform/safe-bash/dist/"));
  modules.push({ specifier, resolved, actualPath, sha256: createHash("sha256").update(await readFile(actualPath)).digest("hex") });
}
console.log(JSON.stringify({ consumerPackage: ownPackage, methods, calls, modules, passed: true }, null, 2));
