import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import type { FuseFollowConfirmation } from "../src/contracts/fuse.js";
import { resolveOwningLayerOperand } from "../src/fs/fuse-runtime.js";
import { BytePath } from "../src/contracts/object.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

for (const bridge of [false, true]) {
  for (const depth of [16, 32, 64, 128]) {
    test(`recursive mkdir uses linear provider traffic at depth ${depth}, bridge=${bridge}`, async () => {
      const raw = createMemoryFuseFileSystem();
      const calls = { lookup: 0, mkdir: 0, forget: 0, acquired: 0 };
      const fs = { ...raw,
        async lookup(...args: Parameters<typeof raw.lookup>) {
          calls.lookup++;
          const entry = await raw.lookup(...args);
          calls.acquired++;
          return entry;
        },
        async mkdir(...args: Parameters<NonNullable<typeof raw.mkdir>>) {
          calls.mkdir++;
          const entry = await raw.mkdir!(...args);
          calls.acquired++;
          return entry;
        },
        async forget(...args: Parameters<typeof raw.forget>) {
          calls.forget += args[1];
          await raw.forget(...args);
        },
      };
      try {
        const path = Array.from({ length: depth }, (_, index) => `/d${index}`).join("");
        const first = bridge
          ? await createNodeFsBridge(fs).mkdir(path, { recursive: true })
          : new TextDecoder().decode((await mkdirFusePath(fs, path, { recursive: true }))!.bytes());
        assert.equal(first, "/d0");
        assert.equal(calls.mkdir, depth);
        assert.equal(calls.forget, calls.acquired);
        assert.ok(calls.lookup <= 3 * depth, `${calls.lookup} lookups for ${depth} directories`);
        assert.ok(calls.forget <= 3 * depth, `${calls.forget} forgets for ${depth} directories`);
      } finally { await raw.destroy(); }
    });
  }
}

test("recursive mkdir retains renamed parents through the missing suffix", async () => {
  const raw = createMemoryFuseFileSystem();
  let renamed = false;
  const fs = { ...raw, async mkdir(...args: Parameters<NonNullable<typeof raw.mkdir>>) {
    const entry = await raw.mkdir!(...args);
    if (!renamed) {
      renamed = true;
      await raw.rename!(raw.root, new TextEncoder().encode("first"), raw.root, new TextEncoder().encode("moved"));
    }
    return entry;
  } };
  try {
    const first = await mkdirFusePath(fs, "/first/child/grandchild", { recursive: true });
    assert.equal(new TextDecoder().decode(first!.bytes()), "/first");
    assert.equal((await createNodeFsBridge(raw).stat("/moved/child/grandchild")).isDirectory(), true);
    await assert.rejects(createNodeFsBridge(raw).stat("/first"), { code: "ENOENT" });
  } finally { await raw.destroy(); }
});

test("recursive mkdir keeps byte spelling through symlinks, dots and repeated separators", async () => {
  const raw = createMemoryFuseFileSystem();
  const bridge = createNodeFsBridge(raw);
  try {
    await bridge.mkdir("/target");
    await bridge.symlink("/target", "/link");
    const path = new BytePath(Uint8Array.of(46, 47, 108, 105, 110, 107, 47, 47, 97, 47, 46, 46, 47, 120, 47));
    const first = await mkdirFusePath(raw, path, { recursive: true });
    assert.deepEqual(first!.bytes(), path.bytes().slice(0, 9));
    assert.equal((await bridge.stat("/target/x")).isDirectory(), true);
    assert.equal(await mkdirFusePath(raw, path, { recursive: true }), undefined);
    assert.deepEqual((await mkdirFusePath(raw, "name.", { recursive: true }))!.bytes(), new TextEncoder().encode("name."));
  } finally { await raw.destroy(); }
});

for (const kind of ["directory", "symlink", "file", "dangling"] as const) {
  test(`recursive mkdir handles a competing ${kind} without leaking references`, async () => {
    const raw = createMemoryFuseFileSystem();
    const bridge = createNodeFsBridge(raw);
    await bridge.mkdir("/target");
    let raced = false, acquired = 0, forgotten = 0;
    const fs = { ...raw,
      async lookup(...args: Parameters<typeof raw.lookup>) {
        const entry = await raw.lookup(...args); acquired++; return entry;
      },
      async mkdir(...args: Parameters<NonNullable<typeof raw.mkdir>>) {
        if (!raced) {
          raced = true;
          if (kind === "directory") await raw.forget((await raw.mkdir!(...args)).ino, 1);
          else if (kind === "file") await bridge.writeFile("/race", "unchanged");
          else await bridge.symlink(kind === "symlink" ? "/target" : "/absent", "/race");
          throw new FsError("EEXIST");
        }
        const entry = await raw.mkdir!(...args); acquired++; return entry;
      },
      async forget(...args: Parameters<typeof raw.forget>) { forgotten += args[1]; await raw.forget(...args); },
    };
    try {
      if (kind === "file") await assert.rejects(mkdirFusePath(fs, "/race/child", { recursive: true }), { code: "EEXIST" });
      else if (kind === "dangling") await assert.rejects(mkdirFusePath(fs, "/race", { recursive: true }), { code: "ENOENT" });
      else {
        const first = await mkdirFusePath(fs, "/race/child", { recursive: true });
        assert.equal(new TextDecoder().decode(first!.bytes()), "/race/child");
        assert.equal((await bridge.stat("/race/child")).isDirectory(), true);
      }
      assert.equal(forgotten, acquired);
    } finally { await raw.destroy(); }
  });
}

for (const phase of ["cancel", "restore", "mkdir", "cleanup"] as const) {
  test(`recursive mkdir releases every acquired inode after ${phase}`, async () => {
    const raw = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(phase);
    let acquired = 0, forgotten = 0;
    const fs = { ...raw,
      async mkdir(...args: Parameters<NonNullable<typeof raw.mkdir>>) {
        if (phase === "mkdir" && acquired === 1) throw reason;
        const entry = await raw.mkdir!(...args);
        acquired++;
        if (phase === "cancel") controller.abort(reason);
        return phase === "restore" ? { ...entry, modeRestore: { async restore() { throw reason; } } } : entry;
      },
      async forget(...args: Parameters<typeof raw.forget>) {
        forgotten += args[1]; await raw.forget(...args);
        throw phase === "cleanup" ? reason : new Error("secondary cleanup failure");
      },
    };
    try {
      await assert.rejects(mkdirFusePath(fs, "/one/two", { recursive: true, signal: controller.signal }), error => error === reason);
      assert.ok(acquired > 0);
      assert.equal(forgotten, acquired);
    } finally { await raw.destroy(); }
  });
}

test("creating a terminal directory does not require search permission on that new directory", async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = { ...raw, async access(...args: Parameters<typeof raw.access>) {
    if (args[0] !== raw.root) throw new FsError("EACCES");
    return raw.access(...args);
  } };
  try {
    assert.equal(new TextDecoder().decode((await mkdirFusePath(fs, "/new/", { recursive: true, mode: 0 }))!.bytes()), "/new");
  } finally { await raw.destroy(); }
});

for (const suffix of ["new/child", "new/", "../peer/child"]) {
  test(`recursive mkdir confirms symlink authority only through the next creation: ${suffix}`, async () => {
    const raw = createMemoryFuseFileSystem();
    const bridge = createNodeFsBridge(raw);
    await bridge.mkdir("/target/nested", { recursive: true });
    await bridge.symlink("/target/nested", "/link");
    let confirmations = 0;
    const fs = { ...raw, async confirmFollow(proof: FuseFollowConfirmation) {
      confirmations++;
      const entry = await resolveOwningLayerOperand(raw, proof, raw.root, {});
      await entry.forget();
    } };
    try {
      const first = await mkdirFusePath(fs, `/link/${suffix}`, { recursive: true });
      assert.ok(first);
      assert.ok(confirmations > 0);
      assert.equal((await bridge.stat(`/link/${suffix}`)).isDirectory(), true);
    } finally { await raw.destroy(); }
  });
}

test("recursive mkdir rejects a later root escape before creating any prefix", async () => {
  const raw = createMemoryFuseFileSystem();
  let creates = 0;
  const fs = { ...raw, async mkdir(...args: Parameters<NonNullable<typeof raw.mkdir>>) {
    creates++; return raw.mkdir!(...args);
  } };
  try {
    await assert.rejects(mkdirFusePath(fs, "/new/../../outside", { recursive: true, root: raw.root }), { code: "EACCES" });
    assert.equal(creates, 0);
  } finally { await raw.destroy(); }
});

test("recursive mkdir materializes implicit ancestors before creating the missing suffix", async () => {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  await transport.putObject({ Bucket: "bucket", Key: "parent/child/file", Body: Uint8Array.of(1) });
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket" });
  try {
    const first = await mkdirFusePath(fs, "/parent/child/new/deep", { recursive: true, mode: 0o700 });
    assert.equal(new TextDecoder().decode(first!.bytes()), "/parent/child/new");
    const bridge = createNodeFsBridge(fs);
    await bridge.unlink("/parent/child/file");
    for (const path of ["/parent", "/parent/child"]) {
      const marker = await transport.headObject({ Bucket: "bucket", Key: path.slice(1) + "/" });
      assert.ok(marker);
      assert.equal((await bridge.stat(path)).mode & 0o777, 0o755);
    }
    assert.equal((await bridge.stat("/parent/child/new/deep")).mode & 0o777, 0o700);
  } finally { await fs.destroy(); }
});
