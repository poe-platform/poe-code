import assert from "node:assert/strict";
import test from "node:test";
import { compareFuseInodes, linkFusePath, readFuseDirectory, readFuseFile, resolveFusePath, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createS3Transport, MockS3Client, createS3FuseFileSystem } from "../../../src/fs/s3/index.js";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";

const payload = new Uint8Array([0, 255, 13, 10, 42]);
const previous = new Uint8Array([70, 0, 71, 128]);

function mounted(left: FuseFileSystem, right: FuseFileSystem) {
  return createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/left", core: left, readOnly: false },
    { path: "/right", core: right, readOnly: false },
  ]);
}

async function preserved(source: FuseFileSystem, target: FuseFileSystem) {
  assert.deepEqual(await readFuseFile(source, "/source"), payload);
  assert.deepEqual(await readFuseFile(target, "/target"), previous);
  const entries = (values: Awaited<ReturnType<typeof readFuseDirectory>>) => values.map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type }));
  assert.deepEqual(entries(await readFuseDirectory(source, "/")), [{ name: "source", type: "file" }]);
  assert.deepEqual(entries(await readFuseDirectory(target, "/")), [{ name: "target", type: "file" }]);
}

for (const direction of ["source", "target"] as const) {
  for (const outcome of ["same", "distinct", "unknown", "error", "invalid", "cancel"] as const) {
    test(`late mounted Memory ${direction} authority ${outcome} precedes content effects`, async () => {
      const memory = createMemoryFuseFileSystem();
      const service = new MockS3Client({ buckets: ["bucket"] });
      const remote = createS3FuseFileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
      const source = direction === "source" ? memory : remote;
      const target = direction === "target" ? memory : remote;
      await writeFuseFile(source, "/source", payload);
      await writeFuseFile(target, "/target", previous);
      const fs = mounted(source, target);
      let queries = 0;
      let controller = new AbortController();
      const reason = new FsError("ENOENT", { message: "caller abort, not missing destination" });
      fs.sameInode = async (_ino, _other, options) => {
        queries++;
        assert.equal(options?.signal, controller.signal);
        if (outcome === "error") throw new FsError("EACCES");
        if (outcome === "cancel") { controller.abort(reason); return false; }
        if (outcome === "invalid") return "invalid" as unknown as boolean;
        return outcome === "unknown" ? undefined : outcome === "same";
      };
      try {
        for (const action of ["compare", "copy"] as const) {
          queries = 0;
          controller = new AbortController();
          const start = service.requests.length;
          const from = await resolveFusePath(fs, "/left/source");
          const to = await resolveFusePath(fs, "/right/target");
          try {
            const operation = action === "compare"
              ? compareFuseInodes(fs, from.ino, fs, to.ino, { signal: controller.signal })
              : runCopy(fs, "/left/source", "/right/target", controller.signal);
            if (outcome === "cancel") await assert.rejects(operation, error => error === reason);
            else if (action === "compare") {
              if (outcome === "error" || outcome === "invalid") await assert.rejects(operation, { code: outcome === "error" ? "EACCES" : "EIO" });
              else assert.equal(await operation, outcome === "unknown" ? undefined : outcome === "same");
            } else {
              const result = await operation as Awaited<ReturnType<typeof runCopy>>;
              assert.equal(result.exitCode, outcome === "distinct" ? 0 : 1, result.stderr);
              if (outcome !== "distinct") assert.ok(result.stderr.includes(outcome === "error" ? "EACCES" : outcome === "invalid" ? "EIO" : outcome === "same" ? "same file" : "ENOTSUP"), result.stderr);
            }
            assert.equal(queries, action === "copy" ? outcome === "distinct" ? 3 : outcome === "invalid" || outcome === "same" ? 2 : 1 : 1);
            if (action === "copy" && outcome === "distinct") {
              assert.deepEqual(await readFuseFile(source, "/source"), payload);
              assert.deepEqual(await readFuseFile(target, "/target"), payload);
            } else {
              assert.ok(service.requests.slice(start).every(request => ["headObject", "listObjectsV2"].includes(request.operation)));
              await preserved(source, target);
            }
          } finally { await from.forget(); await to.forget(); }
        }
      } finally { await fs.destroy(); await memory.destroy(); await remote.destroy(); }
    });
  }
}

test("retained Memory identity distinguishes hardlinks and independent stores", async () => {
  const left = createMemoryFuseFileSystem();
  const right = createMemoryFuseFileSystem();
  await writeFuseFile(left, "/source", payload);
  await linkFusePath(left, "/source", "/alias");
  await writeFuseFile(right, "/target", previous);
  const fs = mounted(left, right);
  const source = await resolveFusePath(fs, "/left/source");
  const alias = await resolveFusePath(fs, "/left/alias");
  const target = await resolveFusePath(fs, "/right/target");
  try {
    assert.equal(await compareFuseInodes(fs, source.ino, fs, alias.ino, {}), true);
    assert.equal((await runCopy(fs, "/left/source", "/left/alias")).exitCode, 1);
    assert.equal(await compareFuseInodes(fs, source.ino, fs, target.ino, {}), false);
    const result = await runCopy(fs, "/left/source", "/right/target");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(left, "/source"), payload);
    assert.deepEqual(await readFuseFile(right, "/target"), payload);
  } finally {
    await source.forget(); await alias.forget(); await target.forget();
    await fs.destroy(); await left.destroy(); await right.destroy();
  }
});

for (const outcome of ["same", "unknown", "cancel"] as const) {
  test(`changed native authority ${outcome} after admission prevents copy effects`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/source", payload);
    await writeFuseFile(fs, "/target", previous);
    const controller = new AbortController();
    const reason = new FsError("ENOENT", { message: "cancel between comparisons" });
    let calls = 0;
    fs.sameInode = async () => {
      if (++calls === 1) return false;
      if (outcome === "cancel") controller.abort(reason);
      return outcome === "same" ? true : undefined;
    };
    try {
      const copying = runCopy(fs, "/source", "/target", controller.signal);
      if (outcome === "cancel") await assert.rejects(copying, error => error === reason);
      else assert.equal((await copying).exitCode, 1);
      assert.equal(calls, 2);
      assert.deepEqual(await readFuseFile(fs, "/source"), payload);
      assert.deepEqual(await readFuseFile(fs, "/target"), previous);
    } finally { await fs.destroy(); }
  });
}
