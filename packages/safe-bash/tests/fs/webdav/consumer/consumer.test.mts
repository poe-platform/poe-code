import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, FsError, Shell, standardCommands, createWebDavFuseFileSystem } from "@poe-platform/safe-bash";
import type { BackingResolver } from "./example.mjs";
import { createNodeFsBridge } from "@poe-platform/safe-fs/node";
import { compareFuseInodes, registerFuseIdentity, resolveFuseIdentity } from "@poe-platform/safe-fs/core";
import { readFuseFile, writeFuseFile, statFusePath, readFuseDirectory, resolveFusePath } from "@poe-platform/safe-bash";
import { applicationWebDav } from "./example.mjs";
import { withBackingDav } from "./provider.mjs";

const payload = new Uint8Array([0, 255, 128, 13, 10, 65]);
const previous = new Uint8Array([79, 76, 68]);
test("consumer resolves the built public package, not TypeScript source", () => {
  assert.ok(import.meta.resolve("@poe-platform/safe-bash").endsWith("/dist/safe-bash/index.js"));
});

async function seeded() {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", payload);
  await writeFuseFile(backing, "/target", previous);
  return backing;
}
function bound(baseUrl: string, resolveBacking: BackingResolver) {
  return applicationWebDav(baseUrl, globalThis.fetch, resolveBacking);
}

for (const command of ["cp", "mv"]) {
  for (const direction of ["to-remote", "from-remote"]) {
    test(`built public consumer: existing-target ${command} ${direction} through actual serialized HTTP`, async () => {
      const backing = await seeded();
      await withBackingDav(backing, async (baseUrl, requests, resolveBacking) => {
        const remote = bound(baseUrl, resolveBacking);
        const mounted = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/local", core: backing, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]);
        const shell = new Shell({ fs: mounted }).use(standardCommands());
        const paths = direction === "to-remote" ? "/local/source /remote/target" : "/remote/source /local/target";
        const result = await shell.exec(`${command} ${paths}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
        assert.deepEqual(await readFuseFile(backing, "/target"), payload);
        if (command === "cp") assert.deepEqual(await readFuseFile(backing, "/source"), payload);
        else await assert.rejects(statFusePath(backing, "/source"), error => error instanceof FsError && error.code === "ENOENT");
        assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)), command === "cp" ? ["source", "target"] : ["target"]);
        assert.ok(requests.includes(direction === "to-remote" ? "PUT" : "GET"));
        assert.equal(requests.includes("DELETE"), command === "mv" && direction === "from-remote");
      });
    });
  }
}

test("built public consumer: validator-less PUT retains moved bytes and warns about timestamps", async () => {
  const backing = await seeded();
  await withBackingDav(backing, async (baseUrl, requests, resolveBacking) => {
    const remote = applicationWebDav(baseUrl, async (url, init) => {
      const response = await globalThis.fetch(url, init);
      if (init.method !== "PUT") return response;
      const headers = new Headers(response.headers);
      headers.delete("etag");
      return new Response(response.body, { status: response.status, headers });
    }, resolveBacking);
    const mounted = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]);
    const result = await new Shell({ fs: mounted }).use(standardCommands()).exec("mv /source /remote/target");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "mv: cannot preserve timestamps for '/remote/target': operation not supported; retaining copied data\n");
    assert.deepEqual(await readFuseFile(backing, "/target"), payload);
    await assert.rejects(statFusePath(backing, "/source"), error => error instanceof FsError && error.code === "ENOENT");
    assert.ok(requests.includes("PUT"));
    assert.equal(requests.includes("PROPPATCH"), false);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
  });
});

for (const command of ["cp", "mv"]) {
  test(`built public consumer: ${command} overlapping backing alias preserves bytes`, async () => {
    const backing = await seeded();
    await withBackingDav(backing, async (baseUrl, requests, resolveBacking) => {
      const remote = bound(baseUrl, resolveBacking);
      const mounted = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]);
      const source = await resolveFusePath(remote, "/source"), target = await resolveFusePath(backing, "/source");
      try { assert.equal(await compareFuseInodes(remote, source.ino, backing, target.ino, {}), true); }
      finally { await source.forget(); await target.forget(); }
      const result = await new Shell({ fs: mounted }).use(standardCommands()).exec(`${command} /remote/source /source`);
      assert.equal(result.exitCode, 1);
      assert.notEqual(result.stderr, "");
      assert.deepEqual(await readFuseFile(backing, "/source"), payload);
      assert.deepEqual(await readFuseFile(backing, "/target"), previous);
      assert.ok(requests.every(method => method === "PROPFIND"));
    });
  });

  test(`built public consumer: absent authority refuses existing-target ${command}`, async () => {
    const backing = await seeded();
    await withBackingDav(backing, async (baseUrl, requests) => {
      const remote = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch, overwritePolicy: "etag" });
      const source = await resolveFusePath(remote, "/source"), target = await resolveFusePath(backing, "/target");
      try { assert.equal(await compareFuseInodes(remote, source.ino, backing, target.ino, {}), undefined); }
      finally { await source.forget(); await target.forget(); }
      const mounted = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]);
      await assert.rejects(createNodeFsBridge(mounted).copyFile("/remote/source", "/target"), error => error instanceof FsError && error.code === "ENOTSUP");
      const result = await new Shell({ fs: mounted }).use(standardCommands()).exec(`${command} /remote/source /target`);
      assert.equal(result.exitCode, 1);
      assert.notEqual(result.stderr, "");
      assert.deepEqual(await readFuseFile(backing, "/source"), payload);
      assert.deepEqual(await readFuseFile(backing, "/target"), previous);
      assert.ok(requests.every(method => method === "PROPFIND"));
    });
  });
}

for (const abort of [false, true]) {
  test(`built public retained identity resolver propagates ${abort ? "abort" : "EACCES"} before content`, async () => {
    const backing = await seeded();
    await withBackingDav(backing, async (baseUrl, requests) => {
      const controller = new AbortController();
      const reason = new FsError("ENOENT");
      let calls = 0;
      const remote = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch });
      registerFuseIdentity(remote, async (ino, options) => {
        assert.equal(options.signal, controller.signal);
        await remote.getattr(ino, undefined, options);
        calls++;
        if (abort) { controller.abort(reason); return undefined; }
        throw new FsError("EACCES");
      });
      const mounted = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]);
      await assert.rejects(createNodeFsBridge(mounted, { signal: controller.signal }).copyFile("/remote/source", "/target"),
        error => abort ? error instanceof Error && error.name === "AbortError" && "code" in error && error.code === "ABORT_ERR"
          : error instanceof FsError && error.code === "EACCES");
      assert.equal(calls, 1);
      assert.ok(requests.every(method => method === "PROPFIND"));
      assert.deepEqual(await readFuseFile(backing, "/source"), payload);
      assert.deepEqual(await readFuseFile(backing, "/target"), previous);
    });
  });
}

test("built public invalid native comparison fails without content requests", async () => {
  const backing = await seeded();
  await withBackingDav(backing, async (baseUrl, requests) => {
    let calls = 0;
    const remote = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch });
    Object.defineProperty(remote, "sameInode", { value: async () => { calls++; return "invalid"; } });
    const source = await resolveFusePath(remote, "/source");
    try {
      await assert.rejects(compareFuseInodes(remote, source.ino, remote, source.ino, {}), error => error instanceof FsError && error.code === "EIO");
    } finally { await source.forget(); }
    assert.equal(calls, 1);
    assert.ok(requests.every(method => method === "PROPFIND"));
    assert.deepEqual(await readFuseFile(backing, "/source"), payload);
  });
});

test("built public native identity uses the current retained authority", async () => {
  const backing = await seeded();
  await withBackingDav(backing, async (_baseUrl, requests) => {
    const view = { ...backing };
    let previousCalls = 0, calls = 0;
    registerFuseIdentity(view, () => { previousCalls++; return undefined; });
    registerFuseIdentity(view, (ino, options) => { calls++; return resolveFuseIdentity(backing, ino, options); });
    const source = await resolveFusePath(view, "/source"), target = await resolveFusePath(backing, "/source");
    try { assert.equal(await compareFuseInodes(view, source.ino, backing, target.ino, {}), true); }
    finally { await source.forget(); await target.forget(); }
    assert.equal(previousCalls, 0); assert.equal(calls, 1);
    assert.deepEqual(requests, []);
    assert.deepEqual(await readFuseFile(backing, "/source"), payload);
  });
});
