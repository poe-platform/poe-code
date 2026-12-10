import { mkdirFusePath, readFuseFile, removeFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import * as native from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { adapters, binary, errno } from "../../fs/conformance/fixtures.js";

for (const adapter of adapters) {
  test(`${adapter.name}: POLICY characterization of file/.. traversal`, async (context) => {
    const { fs } = await adapter.create(context);
    await writeFuseFile(fs, "/file", binary);
    await assert.rejects(statFusePath(fs, "/file/.."), errno("ENOTDIR"));
    context.diagnostic("POLICY: FUSE traversal requires every intermediate component to be a directory");
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
  });

  test(`${adapter.name}: POLICY characterization of terminal-dot destructive source operands`, async (context) => {
    const { fs } = await adapter.create(context);
    for (const operation of ["rm", "rename"] as const) {
      for (const suffix of [".", "child/.."]) {
        const parent = `/${operation}-${suffix === "." ? "dot" : "dotdot"}`;
        await mkdirFusePath(fs, `${parent}/child`, { recursive: true });
        await writeFuseFile(fs, `${parent}/file`, binary);
        const pending = operation === "rm" ? removeFusePath(fs, `${parent}/${suffix}`, { recursive: true })
          : renameFusePath(fs, `${parent}/${suffix}`, `${parent}-moved`);
        await assert.rejects(pending, errno(operation === "rm" ? "EINVAL" : "EBUSY"));
        assert.deepEqual(await readFuseFile(fs, `${parent}/file`), binary);
        assert.equal((await statFusePath(fs, `${parent}/child`)).type, "directory");
        await assert.rejects(statFusePath(fs, `${parent}-moved`), errno("ENOENT"));
      }
    }
    context.diagnostic("POLICY: terminal . and .. source operands reject without mutation (rm EINVAL; rename EBUSY)");
  });
}

async function outcome(operation: () => Promise<void>): Promise<string> {
  try { await operation(); return "success"; }
  catch (error) {
    assert.ok(error instanceof Error && "code" in error && typeof error.code === "string");
    return error.code;
  }
}

for (const adapter of adapters.filter((candidate) => candidate.name === "memory" || candidate.name === "real")) {
  test(`${adapter.name}: POLICY characterization of trailing-slash symlink rm and rename`, async (context) => {
    const { fs, root } = await adapter.create(context);
    assert.ok(fs.symlink);
    for (const operation of ["rm", "rename"] as const) {
      const base = `/${operation}`;
      await mkdirFusePath(fs, `${base}/target`, { recursive: true });
      await writeFuseFile(fs, `${base}/target/file`, binary);
      await symlinkFusePath(fs, "target", `${base}/link`);
      const actual = await outcome(() => operation === "rm" ? removeFusePath(fs, `${base}/link/`, { recursive: true })
        : renameFusePath(fs, `${base}/link/`, `${base}/moved`));
      assert.equal((await statFusePath(fs, `${base}/link`, { followFinal: false })).type, "symlink");
      assert.equal(actual, "ENOTDIR");
      assert.deepEqual(await readFuseFile(fs, `${base}/target/file`), binary);
      await assert.rejects(statFusePath(fs, `${base}/moved`), errno("ENOENT"));
      context.diagnostic(`POLICY: FUSE ${operation}(link/) rejects ENOTDIR and preserves target`);
      if (adapter.name === "memory") continue;
      assert.ok(root);
      const host = join(root, `native-${operation}`);
      await native.mkdir(join(host, "target"), { recursive: true });
      await native.writeFile(join(host, "target/file"), binary);
      await native.symlink("target", join(host, "link"));
      const nativeOutcome = await outcome(() => operation === "rm" ? native.rm(`${host}/link/`, { recursive: true })
        : native.rename(`${host}/link/`, join(host, "moved")));
      const nativeState: Record<string, string> = {};
      for (const name of ["link", "target", "moved"]) {
        try {
          const stat = await native.lstat(join(host, name));
          nativeState[name] = stat.isSymbolicLink() ? "symlink" : stat.isDirectory() ? "directory" : "file";
          if (stat.isDirectory()) assert.deepEqual(new Uint8Array(await native.readFile(join(host, name, "file"))), binary);
        } catch (error) {
          assert.equal((error as NodeJS.ErrnoException).code, "ENOENT");
          nativeState[name] = "missing";
        }
      }
      context.diagnostic(`POLICY: ${JSON.stringify({ operation, adapter: { outcome: actual, link: "symlink", target: "directory", moved: "missing" }, native: { outcome: nativeOutcome, ...nativeState } })}; disposable native comparison, not a fidelity defect or raceproof guarantee`);
    }
  });
}
