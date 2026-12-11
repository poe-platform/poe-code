import { compareEntries } from "../../public-comparison.js";
import { rmdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { FsError } from "../../../../src/contracts/errors.js";
import { createWebDavFuseFileSystem } from "../../../../src/fs/webdav/index.js";
import type { WebDavAtomicEmptyDirectoryBinding, WebDavAtomicEmptyDirectoryRequest, WebDavAtomicEmptyDirectoryResult } from "../../../../src/fs/webdav/index.js";
import { MockDav } from "../mock.js";

const namespaceUrl = "https://dav.test/dav/";
type Remove = WebDavAtomicEmptyDirectoryBinding["removeEmptyDirectory"];
const receipt = (request: WebDavAtomicEmptyDirectoryRequest): WebDavAtomicEmptyDirectoryResult => ({
  operation: request.operation, namespaceUrl: request.namespaceUrl, path: request.path, outcome: "removed",
});
function rejected(code: string, path: string, syscall = "rmdir") {
  return (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, code);
    assert.equal(error.path, path);
    assert.equal(error.syscall, syscall);
    return true;
  };
}
function fixture(remove?: Remove, timeoutMs = 2000) {
  const mock = new MockDav();
  mock.files.set("/empty", null);
  const fs = createWebDavFuseFileSystem({ baseUrl: namespaceUrl, fetch: mock.fetch, timeoutMs,
    ...(remove ? { atomicEmptyDirectory: { namespaceUrl, removeEmptyDirectory: remove } } : {}) });
  return { fs, mock };
}

for (const bound of ["https://DAV.TEST/dav/", "https://dav.test:443/dav/", "https://dav.test/dav",
  "https://dav.test/d%61v/", "https://dav.test/dav//", "https://dav.test/dav/?x=1",
  "https://dav.test/dav/#fragment", "http://dav.test/dav/", "https://dav.test/stock/"]) {
  test(`ordinary noncanonical/mismatched binding is rejected before effects: ${bound}`, () => {
    let effects = 0;
    assert.throws(() => createWebDavFuseFileSystem({ baseUrl: namespaceUrl,
      fetch: async () => { effects++; throw new Error("no transport"); },
      atomicEmptyDirectory: { namespaceUrl: bound, removeEmptyDirectory: async request => { effects++; return receipt(request); } },
    }), (error: unknown) => error instanceof FsError && error.code === "EINVAL");
    assert.equal(effects, 0);
  });
}

test("canonical binding accepts canonicalized configured base, without transport", () => {
  let effects = 0;
  createWebDavFuseFileSystem({ baseUrl: "https://DAV.TEST:443/d%61v", fetch: async () => { effects++; throw new Error(); },
    atomicEmptyDirectory: { namespaceUrl, removeEmptyDirectory: async request => { effects++; return receipt(request); } } });
  assert.equal(effects, 0);
});

for (const [path, code] of [["/", "EBUSY"], ["/empty\0", "EINVAL"], ["/\ud800", "EINVAL"]] as const) {
  test("invalid/root path " + JSON.stringify(path) + " cannot reach metadata or callback", async () => {
    let calls = 0;
    const { fs, mock } = fixture(async request => { calls++; return receipt(request); });
    await assert.rejects(rmdirFusePath(fs, path), rejected(code, path));
    assert.equal(calls, 0);
    assert.equal(mock.requests.length, 0);
  });
}

for (const [path, code] of [["/x/..", "ENOTEMPTY"], ["./", "EINVAL"], ["//empty//./", "EINVAL"]] as const) {
  test("native final dot component " + path + " rejects before callback", async () => {
    let calls = 0;
    const { fs, mock } = fixture(async request => { calls++; return receipt(request); });
    mock.files.set("/x", null);
    await assert.rejects(rmdirFusePath(fs, path), rejected(code, path));
    assert.equal(calls, 0);
    assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
  });
}

for (const [path, canonical] of [["//./empty//", "/empty"], ["empty", "/empty"],
  ["/empty/../other/", "/other"], ["/percent%2Fname/", "/percent%2Fname"],
  ["/snow 雪 & #?%/", "/snow 雪 & #?%"], ["/empty/../../escape", "/escape"]] as const) {
  test(`callback and metadata agree on literal canonical path ${path}`, async () => {
    const seen: string[] = [];
    const { fs, mock } = fixture(async request => {
      assert.equal(Object.isFrozen(request), true);
      assert.equal(request.namespaceUrl, namespaceUrl);
      seen.push(request.path);
      return receipt(request);
    });
    mock.files.set(canonical, null);
    await rmdirFusePath(fs, path);
    assert.deepEqual(seen, [canonical]);
    const target = mock.requests.filter(request => decodeURIComponent(new URL(request.url).pathname).replace(/\/$/u, "") === "/dav" + canonical);
    assert.equal(target.length, 1);
    assert.ok(mock.requests.every(request => request.init.method === "PROPFIND" && request.headers.get("Depth") === "0"));
    assert.ok(mock.requests.every(request => request.url.startsWith(namespaceUrl)));
  });
}

test("ambiguous backslash response cannot authorize an extension callback", async () => {
  let calls = 0;
  const { fs, mock } = fixture(async request => { calls++; return receipt(request); });
  mock.files.set("/empty\\child", null);
  await assert.rejects(rmdirFusePath(fs, "/empty\\child"), rejected("EACCES", "/empty\\child", "webdav"));
  assert.equal(calls, 0);
  assert.equal(mock.files.get("/empty\\child"), null);
  assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
});

test("configured nonempty observation reaches native decision without snapshot listing", async () => {
  let calls = 0;
  const bytes = new Uint8Array([0, 255, 13, 10]);
  const { fs, mock } = fixture(async () => { calls++; throw Object.assign(new Error("nonempty"), { code: "ENOTEMPTY" }); });
  mock.files.set("/empty/child", bytes);
  await assert.rejects(rmdirFusePath(fs, "/empty/"), rejected("ENOTEMPTY", "/empty"));
  assert.equal(calls, 1);
  assert.deepEqual(mock.files.get("/empty/child"), bytes);
  assert.equal(mock.requests.filter(request => new URL(request.url).pathname.replace(/\/$/u, "") === "/dav/empty").length, 1);
});

test("a file cannot become an extension dispatch even with trailing slash", async () => {
  let calls = 0;
  const { fs, mock } = fixture(async request => { calls++; return receipt(request); });
  mock.files.set("/file", new Uint8Array([255]));
  await assert.rejects(rmdirFusePath(fs, "/file/"), rejected("ENOTDIR", "/file/"));
  assert.equal(calls, 0);
});

for (const failure of [null, "failure", { code: "NOT_ERRNO" }, Object.assign(new Error("io"), { code: "EAGAIN" }), new FsError("ENOSPC")]) {
  test(`synchronous host rejection preserves error authority and cause ${String(failure)}`, async () => {
    const { fs } = fixture(() => { throw failure; });
    const expected = failure instanceof FsError ? failure.code : failure instanceof Error ? "EAGAIN" : "EIO";
    await assert.rejects(rmdirFusePath(fs, "//./empty/"), (error: unknown) => {
      if (failure instanceof FsError) {
        rejected(expected, "//./empty/")(error);
        assert.equal((error as Error).cause, failure);
      }
      else {
        rejected(expected, "/empty")(error);
        assert.equal((error as Error).cause, failure);
      }
      return true;
    });
  });
}

for (const change of [{ path: "/empty/" }, { namespaceUrl: "https://DAV.TEST/dav/" }, { outcome: "absent" }, { operation: "atomic-empty-rmdir/v2" }]) {
  test(`receipt mismatch after actual effect is uncertain, never retried: ${JSON.stringify(change)}`, async () => {
    let calls = 0;
    const { fs, mock } = fixture(async request => {
      calls++;
      mock.files.delete(request.path);
      return { ...receipt(request), ...change } as WebDavAtomicEmptyDirectoryResult;
    });
    await assert.rejects(rmdirFusePath(fs, "/empty/"), (error: unknown) => {
      rejected("EIO", "/empty")(error);
      assert.match((error as Error).message, /uncertain/u);
      return true;
    });
    assert.equal(calls, 1);
    assert.equal(mock.files.has("/empty"), false);
    assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
  });
}

test("native effect followed by transport rejection is not rollback or retry", async () => {
  let calls = 0;
  const cause = Object.assign(new Error("connection lost"), { code: "EIO" });
  const { fs, mock } = fixture(async request => { calls++; mock.files.delete(request.path); throw cause; });
  await assert.rejects(rmdirFusePath(fs, "/empty"), rejected("EIO", "/empty"));
  assert.equal(calls, 1);
  assert.equal(mock.files.has("/empty"), false);
  assert.equal(mock.requests.filter(request => new URL(request.url).pathname.replace(/\/$/u, "") === "/dav/empty").length, 1);
});

for (const late of ["resolve", "reject"] as const) {
  test(`timeout bounds callback; late ${late} remains observed without rollback`, async () => {
    let finish!: () => void;
    let signal!: AbortSignal;
    let calls = 0;
    const { fs, mock } = fixture(request => {
      calls++;
      signal = request.signal!;
      return new Promise((resolve, reject) => {
        finish = () => {
          mock.files.delete(request.path);
          if (late === "resolve") resolve(receipt(request));
          else reject(new Error("legitimate late rejection"));
        };
      });
    }, 30);
    const keepAlive = setTimeout(() => {}, 1000);
    try { await assert.rejects(rmdirFusePath(fs, "/empty/"), rejected("ETIMEDOUT", "/empty")); }
    finally { clearTimeout(keepAlive); }
    assert.equal(signal.aborted, true);
    assert.equal(mock.files.has("/empty"), true);
    finish();
    await delay(5);
    assert.equal(mock.files.has("/empty"), false);
    assert.equal(calls, 1);
  });
}

test("callback cancellation wins errno-shaped reasons and keeps caller reason", async () => {
  const controller = new AbortController();
  const reason = new FsError("ENOENT");
  const { fs } = fixture(async request => {
    controller.abort(reason);
    assert.equal(request.signal?.reason, reason);
    throw new FsError("ENOTEMPTY");
  });
  await assert.rejects(rmdirFusePath(fs, "//empty/", { signal: controller.signal }), error => error === reason);
});

test("stock default and strict extension never advertise snapshot or atomic rename", async () => {
  for (const fs of [fixture().fs, fixture(async request => receipt(request)).fs]) {
    assert.notEqual((await fs.getattr(fs.root)).snapshotRmdir, true);
    assert.equal(Reflect.has(fs, "capabilities"), false);
  }
  const { fs, mock } = fixture();
  await assert.rejects(rmdirFusePath(fs, "/empty"), rejected("ENOTSUP", "/empty"));
  assert.equal(mock.files.has("/empty"), true);
  assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
});

test("shared legitimate backing provenance stays same across distinct extension bindings", async () => {
  const mock = new MockDav();
  mock.files.set("/file", new Uint8Array([255, 0]));
  const make = () => createWebDavFuseFileSystem({ baseUrl: namespaceUrl, fetch: mock.fetch,
    atomicEmptyDirectory: { namespaceUrl, removeEmptyDirectory: async request => receipt(request) } });
  const left = make();
  const right = make();
  assert.equal(await compareEntries(left, "/file", right, "/file"), "same");
  assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
});

for (const publishIdentity of [true, false]) {
  test(`legitimate URL alias never becomes distinct storage, identity supplied=${publishIdentity}`, async () => {
    const mock = new MockDav();
    mock.files.set("/file", new Uint8Array([255, 0]));
    const make = (prefix: string) => {
      const baseUrl = `https://dav.test/${prefix}/`;
      return createWebDavFuseFileSystem({ baseUrl,
        fetch: async (url, init) => {
          const response = await mock.fetch(url.replace(`/${prefix}/`, "/dav/"), init);
          let body = (await response.text()).replaceAll("/dav/", `/${prefix}/`);
          if (!publishIdentity) body = body.replace(/<z:resource-id>.*?<\/z:resource-id>/gu, "");
          return new Response(body, { status: response.status, headers: response.headers });
        }, atomicEmptyDirectory: { namespaceUrl: baseUrl, removeEmptyDirectory: async request => receipt(request) } });
    };
    const left = make("dav");
    const right = make("alias");
    assert.equal(await compareEntries(left, "/file", right, "/file"), publishIdentity ? "same" : "unknown");
    assert.equal(Reflect.get(await statFusePath(left, "/file"), "identityScope"), undefined);
    assert.equal(Reflect.get(await statFusePath(right, "/file"), "identityScope"), undefined);
    assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
  });
}

for (const status of [403, 423, 500]) {
  test(`metadata HTTP ${status} reports the failed retained parent before callback`, async () => {
    let calls = 0;
    const fs = createWebDavFuseFileSystem({ baseUrl: namespaceUrl, fetch: async () => new Response(null, { status }),
      atomicEmptyDirectory: { namespaceUrl, removeEmptyDirectory: async request => { calls++; return receipt(request); } } });
    await assert.rejects(rmdirFusePath(fs, "//./empty/"), rejected(status === 403 ? "EACCES" : status === 423 ? "EBUSY" : "EIO", "/", "PROPFIND"));
    assert.equal(calls, 0);
  });
}

test("cancelling one invocation does not poison a parallel binding invocation", async () => {
  const controller = new AbortController();
  let entered!: () => void;
  let finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const { fs, mock } = fixture(request => {
    if (request.path === "/other") {
      assert.equal(request.signal?.aborted, false);
      mock.files.delete("/other");
      return Promise.resolve(receipt(request));
    }
    entered();
    return new Promise(resolve => { finish = () => resolve(receipt(request)); });
  });
  mock.files.set("/other", null);
  const pending = rmdirFusePath(fs, "/empty", { signal: controller.signal });
  const cancelled = assert.rejects(pending, error => error === controller.signal.reason);
  await started;
  controller.abort();
  await rmdirFusePath(fs, "/other");
  await cancelled;
  finish();
  await delay(1);
  assert.equal(mock.files.has("/other"), false);
  assert.equal(mock.files.has("/empty"), true);
});

for (const operation of ["publish", "rename"] as const) {
  test(`${operation} rejects an unsupported source guard with the extension enabled`, async () => {
    const mock = new MockDav();
    mock.files.set("/source", new Uint8Array([255]));
    mock.files.set("/target", new Uint8Array([128]));
    let calls = 0;
    const fs = createWebDavFuseFileSystem({ baseUrl: namespaceUrl, fetch: mock.fetch,
      atomicEmptyDirectory: { namespaceUrl, removeEmptyDirectory: async request => { calls++; return receipt(request); } } });
    const name = new TextEncoder().encode("source"), targetName = new TextEncoder().encode("target");
    const source = await fs.lookup(fs.root, name), target = await fs.lookup(fs.root, targetName);
    try {
      for (const expected of [source.attr.revision!, null]) {
        const entries = [{ parent: fs.root, name, expected }];
        await assert.rejects(operation === "rename" ? fs.rename!(fs.root, name, fs.root, targetName, { entries })
          : fs.publish!(fs.root, targetName, (async function* () { yield new Uint8Array([255]); })(), { entries, expected: target.attr.revision! }), { code: "ENOTSUP" });
      }
      assert.equal(calls, 0);
      assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
      assert.deepEqual(mock.files.get("/source"), new Uint8Array([255]));
      assert.deepEqual(mock.files.get("/target"), new Uint8Array([128]));
    } finally { await fs.forget(source.ino, 1); await fs.forget(target.ino, 1); await fs.destroy(); }
  });
}
