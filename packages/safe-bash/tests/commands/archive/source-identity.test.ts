import { mkdirFusePath, writeFuseFile, renameFusePath, symlinkFusePath, removeFusePath, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/index.js";
import { FsError, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { archive, direct, wrapped } from "./helpers.js";

for (const mode of ["c", "r", "u"]) {
  for (const attack of ["acquisition", "retained"]) {
    test(`tar ${mode} binds source bytes to checked identity during ${attack} ancestor swap`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/work/sub", { recursive: true });
      await mkdirFusePath(fs, "/private");
      const safe = Buffer.from("safe-safe-safe\n");
      const secret = Buffer.from("SECRET-SECRET!\n");
      await writeFuseFile(fs, "/work/sub/a", safe);
      await writeFuseFile(fs, "/private/a", secret);
      if (mode !== "c") await writeFuseFile(fs, "/work/archive.tar", archive());
      let swaps = 0;
      let closes = 0;
      let reads = 0;
      const swap = async <T>(action: () => Promise<T>): Promise<T> => {
        swaps++;
        await renameFusePath(fs, "/work/sub", "/work/original");
        await symlinkFusePath(fs, "/private", "/work/sub");
        try { return await action(); }
        finally {
          await removeFusePath(fs, "/work/sub");
          await renameFusePath(fs, "/work/original", "/work/sub");
        }
      };
      const retained = await resolveFusePath(fs, "/work/sub/a");
      const view = wrapped(fs, {
        async open(ino, options) {
          return ino === retained.ino && attack === "acquisition"
            ? swap(() => fs.open(ino, options)) : fs.open(ino, options);
        },
        async read(ino, fh, offset, size, options) {
          if (ino !== retained.ino) return fs.read(ino, fh, offset, size, options);
          reads++;
          return attack === "retained" ? swap(() => fs.read(ino, fh, offset, size, options)) : fs.read(ino, fh, offset, size, options);
        },
        async release(ino, fh) { if (ino === retained.ino) closes++; await fs.release(ino, fh); },
      });
      const result = await direct([`${mode}f`, "archive.tar", "sub/a"], view);
      const bytes = await readFuseFile(fs, "/work/archive.tar").catch(() => new Uint8Array());
      assert.equal(Buffer.from(bytes).includes(secret), false, "archive disclosed swapped source bytes");
      assert.equal(closes, 1);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.from(bytes).includes(safe), true);
      assert.ok(reads > 0);
      assert.ok(swaps > 0);
      await retained.forget();
    });
  }
}

for (const missing of ["handle", "display identity"]) {
  test(`tar source admission with unavailable ${missing}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/a", Buffer.from("safe"));
    const view = wrapped(fs, missing === "handle" ? { async open() { throw new FsError("ENOTSUP"); } } : {
      async getattr(...args) {
        const { identityDomain: ignoredDomain, dev: ignoredDev, ino: ignoredIno, ...stat } = await fs.getattr(...args);
        return stat;
      },
    });
    const result = await direct(["cf", "archive.tar", "a"], view);
    assert.equal(result.exitCode, missing === "handle" ? 2 : 0, result.stderr);
    if (missing === "handle") await assert.rejects(statFusePath(fs, "/work/archive.tar"), { code: "ENOENT" });
    else {
      const extracted = await direct(["xOf", "archive.tar"], fs);
      assert.equal(extracted.exitCode, 0, extracted.stderr);
      assert.equal(extracted.stdout, "safe");
    }
  });
}
