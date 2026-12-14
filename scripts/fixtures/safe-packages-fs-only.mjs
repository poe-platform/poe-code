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
const { openGithubFuseFileSystem, openGithubNamespaceFuseFileSystem } = await import('@poe-platform/safe-fs/fs/github');
const { createMountFuseFileSystem } = await import('@poe-platform/safe-fs/core');
const { readFuseDirectory } = await import('@poe-platform/safe-fs/runtime-core');
const sha = 'a'.repeat(40);
const tree = 'b'.repeat(40), nested = 'c'.repeat(40), blob = 'd'.repeat(40);
const githubRequests = [];
const fetchGithub = async (url, init) => {
  githubRequests.push(url);
  assert.equal(init.method, 'GET');
  assert.equal(new URL(url).search, '');
  if (url === 'https://api.github.com/repos/example/source') return Response.json({ default_branch: 'main' });
  if (url.endsWith('/commits/refs%2Fheads%2Fmain')) {
    assert.equal(new Headers(init.headers).get('accept'), 'application/vnd.github.sha');
    return new Response(sha);
  }
  if (url.endsWith('/git/commits/' + sha)) return Response.json({ sha, tree: { sha: tree } });
  if (url.endsWith('/git/trees/' + tree)) return Response.json({ sha: tree, truncated: false, tree: [
    { path: 'README.md', mode: '100644', type: 'blob', sha: blob, size: 2 },
    { path: 'src', mode: '040000', type: 'tree', sha: nested },
    { path: 'unrelated', mode: '040000', type: 'tree', sha: 'e'.repeat(40) },
  ] });
  if (url.endsWith('/git/trees/' + nested)) return Response.json({ sha: nested, truncated: false, tree: [
    { path: 'file.txt', mode: '100644', type: 'blob', sha: blob, size: 2 },
  ] });
  assert.ok(url.endsWith('/git/blobs/' + blob), 'Unexpected GitHub request: ' + url);
  return Response.json({ sha: blob, size: 2, encoding: 'base64', content: 'b2s=' });
};
const github = await openGithubFuseFileSystem({ owner: 'example', repo: 'source', fetch: fetchGithub });
const scratch = createMemoryFuseFileSystem();
const mounted = createMountFuseFileSystem([{ path: '/', core: scratch, readOnly: false }, { path: '/repo', core: github, readOnly: true }]);
try {
  const opening = ['https://api.github.com/repos/example/source', ...['commits/refs%2Fheads%2Fmain', 'git/commits/' + sha].map(path => 'https://api.github.com/repos/example/source/' + path)];
  assert.deepEqual(githubRequests, opening);
  assert.equal(github.commit.sha, sha);
  assert.equal(github.commit.tree, tree);
  assert.equal(new TextDecoder().decode(await readFuseFile(mounted, '/repo/README.md')), 'ok');
  const expected = [...opening, ...['git/trees/' + tree, 'git/blobs/' + blob].map(path => 'https://api.github.com/repos/example/source/' + path)];
  assert.deepEqual(githubRequests, expected);
  assert.equal(new TextDecoder().decode(await readFuseFile(mounted, '/repo/README.md')), 'ok');
  await assert.rejects(writeFuseFile(mounted, '/repo/README.md', new Uint8Array()), { code: 'EROFS' });
  assert.deepEqual(githubRequests, expected);
} finally { await mounted.destroy(); await github.destroy(); await scratch.destroy(); }
console.log('Standalone SafeFS: lazy pinned GitHub mount passed');

githubRequests.length = 0;
const resolutions = [];
const catalog = await openGithubNamespaceFuseFileSystem({
  repositories: [{ owner: 'example', repo: 'source', description: 'Application source.\n\nStart in `src/`.' }],
  fetch: fetchGithub,
  resolveCommit: async ({ owner, repo }) => { resolutions.push({ owner, repo }); return sha; },
});
try {
  const entries = await readFuseDirectory(catalog, '/');
  assert.deepEqual(entries.map(entry => new TextDecoder().decode(entry.name)), ['AGENTS.md', 'example--source']);
  for (const entry of entries) {
    const found = await catalog.lookup(catalog.root, entry.name);
    assert.equal(found.attr.type, entry.type);
    assert.deepEqual(await catalog.getattr(found.ino), found.attr);
    await catalog.forget(found.ino, 1);
    const again = await catalog.lookup(catalog.root, entry.name);
    assert.equal(await catalog.sameInode(found.ino, again.ino), true);
    await catalog.forget(again.ino, 1);
  }
  const guide = await readFuseFile(catalog, '/AGENTS.md');
  assert.equal(new TextDecoder().decode(guide), '# Repositories\n\n## [example/source](./example--source/)\n\nApplication source.\n\nStart in `src/`.\n');
  await assert.rejects(writeFuseFile(catalog, '/AGENTS.md', new Uint8Array()), { code: 'EROFS' });
  assert.deepEqual(githubRequests, []);
  assert.deepEqual(resolutions, []);

  const expectedRequests = [], expectedResolutions = [];
  for (const { owner, repo } of [{ owner: 'example', repo: 'source' }, { owner: 'other', repo: 'tools--extra' }]) {
    const filename = `/${owner}--${repo}/src/file.txt`;
    assert.equal(new TextDecoder().decode(await readFuseFile(catalog, filename)), 'ok');
    expectedRequests.push(...['git/commits/' + sha, 'git/trees/' + tree, 'git/trees/' + nested, 'git/blobs/' + blob]
      .map(path => `https://api.github.com/repos/${owner}/${repo}/` + path));
    expectedResolutions.push({ owner, repo });
    assert.deepEqual(githubRequests, expectedRequests);
    assert.deepEqual(resolutions, expectedResolutions);
    assert.equal(new TextDecoder().decode(await readFuseFile(catalog, filename)), 'ok');
    await assert.rejects(writeFuseFile(catalog, filename, new Uint8Array()), { code: 'EROFS' });
    assert.deepEqual(githubRequests, expectedRequests);
    assert.deepEqual(resolutions, expectedResolutions);
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(catalog, '/example--source/src/file.txt')), 'ok');
  assert.deepEqual((await readFuseDirectory(catalog, '/')).map(entry => new TextDecoder().decode(entry.name)), ['AGENTS.md', 'example--source', 'other--tools--extra']);
  assert.deepEqual(await readFuseFile(catalog, '/AGENTS.md'), guide);
  assert.deepEqual(githubRequests, expectedRequests);
  assert.deepEqual(resolutions, expectedResolutions);
} finally { await catalog.destroy(); }
console.log('Standalone SafeFS: local guide, flat GitHub catalog, targeted reads and cache passed');
