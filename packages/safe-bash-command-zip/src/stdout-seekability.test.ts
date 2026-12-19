import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource } from "safe-bash-contracts";
import { createZipCommand } from "./index.js";

for (const capability of [true, false, undefined, "ENOTSUP"] as const) {
  test(`ZIP checks unknown stdout seekability before choosing archive headers: ${capability}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("hello"));
    const chunks: Uint8Array[] = [];
    let probes = 0, closes = 0, stderr = "";
    const result = await createZipCommand().execute({
      command: "zip", args: ["-q", "-", "input"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { chunks.push(bytes); } },
      stdoutFile: { path: "/out" },
      admittedHandles: { async acquire(fd, rights) {
        assert.equal(fd, 1);
        assert.deepEqual(rights, ["stat"]);
        return { identity: {}, async fileInfo() {
          probes++;
          if (capability === "ENOTSUP") throw new FsError(capability);
          return capability === undefined ? undefined : { seekable: capability };
        }, async close() { closes++; } };
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(probes, 1);
    assert.equal(closes, 1);
    const archive = Buffer.concat(chunks);
    assert.equal(archive.readUInt32LE(0), 0x04034b50);
    assert.equal(Boolean(archive.readUInt16LE(6) & 8), capability !== true);
  });
}

test("ZIP does not treat a failed stdout seekability query as a nonseekable stream", async () => {
  const fs = createMemoryFuseFileSystem();
  let writes = 0, closes = 0;
  const result = await createZipCommand().execute({
    command: "zip", args: ["-q", "-", "-"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource("hello"),
    stdout: { async write() { writes++; } },
    stdoutFile: { path: "/out" },
    admittedHandles: { async acquire() {
      return { identity: {}, async fileInfo() { throw new FsError("EACCES"); }, async close() { closes++; } };
    } },
    stderr: { async write() {} },
  });
  assert.notEqual(result.exitCode, 0);
  assert.equal(writes, 0);
  assert.equal(closes, 1);
});
