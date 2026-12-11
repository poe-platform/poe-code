import { accessFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../../../src/contracts/errors.js";
import { createReadOnlyFuseFileSystem } from "../../../../src/fs/readonly/index.js";
import { createWebDavFuseFileSystem } from "../../../../src/fs/webdav/index.js";
import { Shell } from "../../../../src/shell/index.js";
import { multistatus, resource, xmlResponse } from "../mock.js";

type Respond = (url: string, init: RequestInit, count: number) => Response | Promise<Response>;

function fixture(respond: Respond = url => xmlResponse(multistatus(resource(new URL(url).pathname, true)))) {
  const requests: { url: string; init: RequestInit; depth: string | null }[] = [];
  const filesystem = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    requests.push({ url, init, depth: new Headers(init.headers).get("Depth") });
    return respond(url, init, requests.length);
  } });
  return { filesystem, requests };
}

const errno = (code: string) => (error: unknown): boolean => error instanceof FsError && error.code === code;

for (const mode of [1, 5]) {
  test(`directory mode ${mode} uses only the required metadata depths`, async () => {
    const { filesystem, requests } = fixture();
    const entry = await filesystem.lookup(filesystem.root, new TextEncoder().encode("folder"));
    requests.length = 0;
    try {
      await filesystem.access(entry.ino, mode);
      assert.deepEqual(requests.map(request => request.depth), mode === 1 ? ["0"] : ["0", "1"]);
      assert.ok(requests.every(request => request.init.method === "PROPFIND" && request.init.redirect === "manual" && request.init.credentials === "omit"));
      assert.equal(entry.attr.permissions, false);
      assert.equal((await filesystem.getattr(entry.ino)).permissions, false);
    } finally { await filesystem.forget(entry.ino, 1); }
  });

  test(`file mode ${mode} remains unsupported without GET`, async () => {
    const { filesystem, requests } = fixture(url => xmlResponse(multistatus(resource(new URL(url).pathname, new URL(url).pathname === "/dav/", 1))));
    const entry = await filesystem.lookup(filesystem.root, new TextEncoder().encode("file"));
    requests.length = 0;
    try {
      await assert.rejects(filesystem.access(entry.ino, mode), errno("ENOTSUP"));
      assert.deepEqual(requests.map(request => request.init.method), ["PROPFIND"]);
      await assert.rejects(accessFusePath(filesystem, "/file/", mode), errno("ENOTDIR"));
    } finally { await filesystem.forget(entry.ino, 1); }
  });

  for (const [label, accepted, rejected] of [
    ["ASCII", "/" + "a".repeat(65535), "/" + "a".repeat(65536)],
    ["two-byte UTF8", "/" + "é".repeat(32767) + "a", "/" + "é".repeat(32768)],
    ["four-byte UTF8", "/" + "😀".repeat(16383) + "abc", "/" + "😀".repeat(16384)],
    ["slashes", "/".repeat(65536), "/".repeat(65537)],
    ["components", "/a".repeat(256), "/a".repeat(257)],
    ["dot components", "/.".repeat(256), "/.".repeat(257)],
    ["removed components", "/a/..".repeat(128), "/a/..".repeat(128) + "/."],
  ]) {
    test(`mode ${mode} configured inclusive raw ${label} bounds precede requests`, async () => {
      const { filesystem, requests } = fixture();
      const options = { pathLimits: { maxPathBytes: 65_536, maxPathComponents: 256 } };
      await accessFusePath(filesystem, accepted!, mode, options);
      const before = requests.length;
      await assert.rejects(accessFusePath(filesystem, rejected!, mode, options), errno("ENAMETOOLONG"));
      assert.equal(requests.length, before);
    });
  }

  test(`mode ${mode} rejects NUL before transport and non-UTF8 DAV names before child requests`, async () => {
    const { filesystem, requests } = fixture();
    await assert.rejects(accessFusePath(filesystem, "/nul\0", mode), errno("EINVAL"));
    assert.equal(requests.length, 0);
    for (const name of [Uint8Array.of(255), Uint8Array.of(0xed, 0xa0, 0x80)]) {
      await assert.rejects(filesystem.lookup(filesystem.root, name), errno("ENOTSUP"));
    }
    assert.equal(requests.length, 0);
  });

  test(`mode ${mode} cannot resolve outside a retained root`, async () => {
    const { filesystem, requests } = fixture();
    await assert.rejects(accessFusePath(filesystem, "/../escape", mode, { root: filesystem.root }), errno("EACCES"));
    assert.ok(requests.every(request => new URL(request.url).pathname === "/dav/"));
  });
}

for (const mode of [0, 1, 4, 5]) {
  test(`mode ${mode} admits long paths when no path limits are configured`, async () => {
    const { filesystem } = fixture();
    await accessFusePath(filesystem, "/".repeat(65537), mode);
    await accessFusePath(filesystem, "/.".repeat(257), mode);
  });
}

test("each X_OK call obtains fresh metadata; later denial is not cached away", async () => {
  let denied = false;
  const { filesystem, requests } = fixture(url => !denied
    ? xmlResponse(multistatus(resource(new URL(url).pathname, true))) : new Response(null, { status: 403 }));
  const entry = await filesystem.lookup(filesystem.root, new TextEncoder().encode("folder"));
  requests.length = 0;
  try {
    await filesystem.access(entry.ino, 1);
    denied = true;
    await assert.rejects(filesystem.access(entry.ino, 1), errno("EACCES"));
    assert.deepEqual(requests.map(request => request.depth), ["0", "0"]);
  } finally { await filesystem.forget(entry.ino, 1); }
});

test("X_OK does not imply listing or child access", async () => {
  const { filesystem, requests } = fixture((url, init) => new Headers(init.headers).get("Depth") === "1" || url.endsWith("/child")
    ? new Response(null, { status: 403 }) : xmlResponse(multistatus(resource(new URL(url).pathname, true))));
  const entry = await filesystem.lookup(filesystem.root, new TextEncoder().encode("folder"));
  requests.length = 0;
  try {
    await filesystem.access(entry.ino, 1);
    await assert.rejects(filesystem.access(entry.ino, 5), errno("EACCES"));
    await assert.rejects(filesystem.lookup(entry.ino, new TextEncoder().encode("child")), errno("EACCES"));
    assert.deepEqual(requests.map(request => request.depth), ["0", "0", "1", "0", "0"]);
  } finally { await filesystem.forget(entry.ino, 1); }
});

test("mode5 rejects a self-file replacement in its listing without identity invention", async () => {
  const { filesystem } = fixture((url, init) => xmlResponse(multistatus(resource(new URL(url).pathname,
    new Headers(init.headers).get("Depth") === "0", 1))));
  await assert.rejects(accessFusePath(filesystem, "/folder", 5), errno("ENOTDIR"));
});

for (const [status, code] of [[401, "EACCES"], [403, "EACCES"], [404, "ENOENT"], [423, "EBUSY"], [500, "EIO"], [501, "ENOTSUP"]] as const) {
  test(`directory X_OK preserves HTTP${status} as ${code}`, async () => {
    const { filesystem, requests } = fixture(() => new Response(null, { status }));
    await assert.rejects(accessFusePath(filesystem, "/folder", 1), errno(code));
    assert.equal(requests.length, 1);
  });
}

test("missing descendant retains shallow ancestor-file ENOTDIR refinement", async () => {
  const { filesystem, requests } = fixture(url => url.endsWith("/child") ? new Response(null, { status: 404 })
    : xmlResponse(multistatus(resource(new URL(url).pathname, new URL(url).pathname === "/dav/", 1))));
  await assert.rejects(accessFusePath(filesystem, "/folder/child", 1), errno("ENOTDIR"));
  assert.deepEqual(requests.map(request => new URL(request.url).pathname), ["/dav/", "/dav/folder"]);
});

for (const mode of [-1, 8, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
  test(`invalid numeric mode ${String(mode)} causes no provider request`, async () => {
    const { filesystem, requests } = fixture();
    await assert.rejects(filesystem.access(filesystem.root, mode), errno("EINVAL"));
    assert.equal(requests.length, 0);
  });
}

for (const mode of [0, 1, 2, 3, 4, 5, 6, 7]) {
  test(`mode ${mode} preserves pre-abort reason before pathname acquisition`, async () => {
    const { filesystem, requests } = fixture();
    const options = { signal: AbortSignal.abort("stop") };
    for (const view of [filesystem, createReadOnlyFuseFileSystem(filesystem)]) {
      await assert.rejects(accessFusePath(view, "/folder", mode, options), reason => reason === "stop");
    }
    assert.equal(requests.length, 0);
  });
}

for (const mode of [2, 3, 6, 7]) {
  test(`write-containing mode ${mode} fails before requesting retained resource metadata`, async () => {
    const { filesystem, requests } = fixture();
    await assert.rejects(filesystem.access(filesystem.root, mode), errno("ENOTSUP"));
    await assert.rejects(createReadOnlyFuseFileSystem(filesystem).access(filesystem.root, mode), errno("EROFS"));
    assert.equal(requests.length, 0);
  });
}

for (const [mode, at, reason] of [[1, "0", null], [5, "0", null], [5, "1", 0]] as const) {
  test(`mode ${mode} preserves cancellation in depth ${at} and stops subsequent requests`, async () => {
    const controller = new AbortController();
    let armed = false;
    const { filesystem, requests } = fixture((url, init) => {
      const response = xmlResponse(multistatus(resource(new URL(url).pathname, true)));
      if (armed && new Headers(init.headers).get("Depth") === at) controller.abort(reason);
      return response;
    });
    const entry = await filesystem.lookup(filesystem.root, new TextEncoder().encode("folder"));
    requests.length = 0;
    armed = true;
    try {
      await assert.rejects(filesystem.access(entry.ino, mode, { signal: controller.signal }), error => Object.is(error, reason));
      assert.deepEqual(requests.map(request => request.depth), at === "1" ? ["0", "1"] : ["0"]);
    } finally { await filesystem.forget(entry.ino, 1); }
  });
}

test("plain and readonly cd retain existing metadata-only behavior", async () => {
  for (const readOnly of [false, true]) {
    const { filesystem, requests } = fixture();
    const selected = readOnly ? createReadOnlyFuseFileSystem(filesystem) : filesystem;
    await accessFusePath(selected, "/folder", 1);
    assert.ok(requests.length > 0 && requests.every(request => request.depth === "0"));
    requests.length = 0;
    const shell = new Shell({ fs: selected, cwd: "/", env: { HOME: "/", PATH: "" } });
    try {
      const result = await shell.exec("cd /folder; pwd");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "/folder\n");
      assert.equal(result.stderr, "");
      // Native retained resolution checks directory metadata without byte reads.
      assert.ok(requests.length > 0 && requests.every(request => request.depth === "0"));
      assert.ok(requests.every(request => request.init.method === "PROPFIND" && ["/dav/", "/dav/folder"].includes(new URL(request.url).pathname)));
    } finally { await shell.dispose(); }
  }
});

for (const status of [200, 403]) test(`regular-file R_OK verifies GET authorization: HTTP ${status}`, async () => {
  const { filesystem, requests } = fixture((url, init) => init.method === "GET"
    ? new Response(null, { status }) : xmlResponse(multistatus(resource(new URL(url).pathname, new URL(url).pathname === "/dav/", 1))));
  const entry = await filesystem.lookup(filesystem.root, new TextEncoder().encode("file"));
  requests.length = 0;
  try {
    const access = filesystem.access(entry.ino, 4);
    if (status === 200) await access;
    else await assert.rejects(access, errno("EACCES"));
    assert.deepEqual(requests.map(request => request.init.method), ["PROPFIND", "GET"]);
  } finally { await filesystem.forget(entry.ino, 1); }
});
