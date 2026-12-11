import { writeFuseFile, readFuseFile } from '@poe-platform/safe-fs/core';
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { FsError, createMemoryFuseFileSystem, parseXml, XmlLimitError } from "@poe-platform/safe-fs/core";
import { createMemoryFuseFileSystem as directMemory } from "@poe-platform/safe-fs/fs/memory";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/node";
import * as xml from "@poe-platform/safe-fs/xml";

const require = createRequire(import.meta.url);
for (const dependency of ["poe-code", "@poe-platform/safe-js", "@poe-platform/safe-bash", "yaml", "jose"]) {
  assert.throws(() => require.resolve(dependency), { code: "MODULE_NOT_FOUND" });
}
assert.equal(createMemoryFuseFileSystem, directMemory);
assert.equal(parseXml, xml.parseXml);
assert.equal(XmlLimitError, xml.XmlLimitError);
assert.equal(parseXml("<root/>").name, "root");
assert.throws(() => parseXml("<root><child/></root>", { maxNodes: 1 }), XmlLimitError);
const memory = createMemoryFuseFileSystem();
try {
  await writeFuseFile(memory, "/note", new TextEncoder().encode("standalone"));
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/note")), "standalone");
  await assert.rejects(readFuseFile(memory, "/missing"), error => error instanceof FsError && error.code === "ENOENT");
} finally { await memory.destroy(); }
const real = await openRealFuseFileSystem(process.cwd());
try {
  assert.ok((await readFuseFile(real, "/package.json")).length > 0);
  await assert.rejects(readFuseFile(real, "/missing"), error => error instanceof FsError && error.code === "ENOENT");
} finally { await real.destroy(); }
console.log("Standalone SafeFS: memory, Node adapter, typed errors and no CLI/interpreter dependency passed");

// Lightweight installed-package smoke: the provider and mount are public exports.
const { openGithubFuseFileSystem } = await import('@poe-platform/safe-fs/fs/github');
const { createMountFuseFileSystem } = await import('@poe-platform/safe-fs/core');
const sha = 'a'.repeat(40);
let githubBlobRequests = 0;
const github = await openGithubFuseFileSystem({ owner: 'example', repo: 'source', fetch: async (url, init) => {
  assert.equal(init.method, 'GET');
  if (url.endsWith('/commits/HEAD')) return new Headers(init.headers).get('accept') === 'application/vnd.github.sha'
    ? new Response(sha) : Response.json({ sha, commit: { tree: { sha } } });
  if (url.endsWith('/git/commits/' + sha)) return Response.json({ sha, tree: { sha } });
  if (url.endsWith('/git/trees/' + sha)) return Response.json({ sha, truncated: false, tree: [
    { path: 'README.md', mode: '100644', type: 'blob', sha, size: 2 },
  ] });
  assert.ok(url.endsWith('/git/blobs/' + sha));
  githubBlobRequests++;
  return Response.json({ sha, size: 2, encoding: 'base64', content: 'b2s=' });
} });
const scratch = createMemoryFuseFileSystem();
const mounted = createMountFuseFileSystem([{ path: '/', core: scratch, readOnly: false }, { path: '/repo', core: github, readOnly: true }]);
try {
  assert.equal(githubBlobRequests, 0);
  assert.equal(github.commit.sha, sha);
  assert.equal(new TextDecoder().decode(await readFuseFile(mounted, '/repo/README.md')), 'ok');
  assert.equal(githubBlobRequests, 1);
  await assert.rejects(writeFuseFile(mounted, '/repo/README.md', new Uint8Array()), { code: 'EROFS' });
} finally { await mounted.destroy(); await github.destroy(); await scratch.destroy(); }
console.log('Standalone SafeFS: lazy pinned GitHub mount passed');
