import { mkdirFusePath, writeFuseFile, renameFusePath, symlinkFusePath, readFuseFile, statFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { archive, direct, member, wrapped } from "./helpers.js";

for (const scenario of ["success", "ancestor", "ancestor-symlink", "failure"]) {
  test(`tar confined atomic extraction: ${scenario}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/sub", { recursive: true });
    await writeFuseFile(fs, "/work/input.tar", archive(member("sub/a", Buffer.from("payload"))));
    if (scenario === "failure") await writeFuseFile(fs, "/work/sub/a", Buffer.from("original"));
    let publications = 0;
    const view = wrapped(fs, {
      create: undefined, write: undefined, append: undefined, mkdir: undefined, setattr: undefined,
      async publish(...args) {
        publications++;
        if (scenario.startsWith("ancestor")) {
          await renameFusePath(fs, "/work/sub", "/work/old");
          if (scenario === "ancestor-symlink") { await mkdirFusePath(fs, "/private"); await symlinkFusePath(fs, "/private", "/work/sub"); }
          else await mkdirFusePath(fs, "/work/sub");
        }
        if (scenario === "failure") throw new Error("publication failed");
        return fs.publish!(...args);
      },
    });
    const result = await direct(["xf", "input.tar"], view);
    assert.equal(publications, 1, result.stderr);
    assert.equal(result.exitCode, scenario === "success" ? 0 : 2, result.stderr);
    if (scenario === "success") assert.equal(Buffer.from(await readFuseFile(fs, "/work/sub/a")).toString(), "payload");
    else if (scenario === "failure") assert.equal(Buffer.from(await readFuseFile(fs, "/work/sub/a")).toString(), "original");
    else await assert.rejects(statFusePath(fs, "/work/sub/a", { followFinal: false }), { code: "ENOENT" });
    const old = scenario.startsWith("ancestor") ? "/work/old" : "/work/sub";
    assert.deepEqual((await readFuseDirectory(fs, old)).map(entry => new TextDecoder().decode(entry.name)), scenario === "success" || scenario === "failure" ? ["a"] : []);
  });
}

test("tar reads a read-only mount and stages into an external writable destination", async () => {
  const { createMountFuseFileSystem, createReadOnlyFuseFileSystem } = await import("@poe-code/safe-fs/core");
  const input = createMemoryFuseFileSystem();
  await writeFuseFile(input, "/input.tar", archive(member("nested/", new Uint8Array(), "5"), member("nested/a", Buffer.from("mounted"))));
  const output = createMemoryFuseFileSystem();
  await mkdirFusePath(output, "/work");
  const mounted = createMountFuseFileSystem([{ path: "/", core: output, readOnly: false }, { path: "/input", core: createReadOnlyFuseFileSystem(input), readOnly: false }]);
  const confined = wrapped(mounted, { create: undefined, write: undefined, append: undefined });
  const result = await direct(["xf", "/input/input.tar", "-C", "/work"], confined);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(output, "/work/nested/a")).toString(), "mounted");
  assert.deepEqual(Buffer.from(await readFuseFile(input, "/input.tar")), archive(member("nested/", new Uint8Array(), "5"), member("nested/a", Buffer.from("mounted"))));
});
