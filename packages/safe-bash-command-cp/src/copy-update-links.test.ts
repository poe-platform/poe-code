import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

for (const [options, linked] of [
  [["-RTu", "--preserve=links"], true],
  [["-auT"], true],
  [["-RTu"], false],
  [["-RT", "--preserve=links"], true],
] as const) {
  test(`cp ${options.join(" ")} handles a newer destination for a repeated source inode`, async t => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/s");
      await mkdirFusePath(fs, "/d");
      const sourceBytes = new TextEncoder().encode("source");
      const newerBytes = new TextEncoder().encode("newer");
      await writeFuseFile(fs, "/s/a", sourceBytes);
      await linkFusePath(fs, "/s/a", "/s/b");
      await setattrFusePath(fs, "/s/a", { mtimeNs: 1n });
      await writeFuseFile(fs, "/d/b", newerBytes);
      await setattrFusePath(fs, "/d/b", { mtimeNs: 2n });
      const source = await statFusePath(fs, "/s/a");
      const destination = await statFusePath(fs, "/d/b");
      const read = t.mock.method(fs, "read");
      const releases: ReturnType<typeof t.mock.fn>[] = [];
      let stderr = "";
      const result = await createCpCommand().execute({
        command: "cp", args: [...options, "/s", "/d"], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        memoryBudget: { reserve(bytes) {
          assert.ok(bytes > 0);
          const release = t.mock.fn();
          releases.push(release);
          return release;
        } },
      });
      assert.deepEqual({ ...result, stderr }, { exitCode: 0, stderr: "" });
      const first = await statFusePath(fs, "/d/a");
      const second = await statFusePath(fs, "/d/b");
      assert.equal(first.ino === second.ino, linked);
      assert.notEqual(first.ino, source.ino);
      if (!linked) {
        assert.equal(second.ino, destination.ino);
        assert.equal(second.mtimeNs, 2n);
      }
      // Copy the payload once; relinking must not read it again.
      const reads = await Promise.all(read.mock.calls.map(call => call.result));
      assert.equal(reads.filter(bytes => bytes && bytes.byteLength > 0).length, 1);
      if (linked) assert.ok(releases.length > 0);
      for (const release of releases) assert.equal(release.mock.callCount(), 1);
      assert.deepEqual(await readFuseFile(fs, "/d/a"), sourceBytes);
      assert.deepEqual(await readFuseFile(fs, "/d/b"), linked ? sourceBytes : newerBytes);
      for (const path of ["/s/a", "/s/b"]) {
        const after = await statFusePath(fs, path);
        assert.equal(after.ino, source.ino);
        assert.equal(after.nlink, source.nlink);
        assert.equal(after.mtimeNs, 1n);
        assert.deepEqual(await readFuseFile(fs, path), sourceBytes);
      }
    } finally { await fs.destroy(); }
  });
}
