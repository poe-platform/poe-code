import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import reference from "./fixtures/compare-time-reference.json" with { type: "json" };

for (const fixture of reference.cases) for (const chunkSize of [1, 65536]) {
  test(`tar compares ${fixture.format} mtime ${fixture.mtimeNs}, ${chunkSize}-byte reads`, async () => {
    const memory = createMemoryFuseFileSystem();
    // Match the native recorder's identity without testing ownership changes.
    const fs: FuseFileSystem = {
      ...memory,
      async lookup(...args) {
        const entry = await memory.lookup(...args);
        return { ...entry, attr: { ...entry.attr, uid: reference.uid, gid: reference.gid } };
      },
      async getattr(...args) { return { ...await memory.getattr(...args), uid: reference.uid, gid: reference.gid }; },
      read(ino, fh, offset, length, options) { return memory.read(ino, fh, offset, Math.min(length, chunkSize), options); },
    };
    const archive = gunzipSync(Buffer.from(fixture.archive, "base64"));
    assert.equal(archive.includes(Buffer.from(" mtime=")), fixture.mtimeKeyword);
    const command = createTarCommand();
    try {
      await writeFuseFile(fs, "/input.tar", archive);
      await writeFuseFile(fs, "/data", Buffer.from(reference.payload));
      for (const { mtimeNs, ...expected } of fixture.comparisons) {
        await setattrFusePath(fs, "/data", { mode: reference.mode, mtimeNs: BigInt(mtimeNs) });
        const stat = await statFusePath(fs, "/data");
        assert.equal(stat.mtimeNs, BigInt(mtimeNs));
        assert.equal(stat.mode! & 0o7777, reference.mode);
        assert.equal(stat.nlink, 1n);
        const values = createCommandArguments(["-df", "input.tar"]);
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "tar", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" }, fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ ...result, stdout, stderr }, expected, `live mtime ${mtimeNs}`);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data")), Buffer.from(reference.payload));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.tar")), archive);
      }
    } finally { await fs.destroy(); }
  });
}
