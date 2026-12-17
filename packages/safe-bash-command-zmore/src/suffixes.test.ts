import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createZmoreCommand } from "./index.js";

test("zmore finds compressed suffixes while preserving named headings and literal files", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/logs");
  const files = { "first.gz": gzipSync("gz\n"), "second.z": gzipSync("z\n"),
    "third.Z": gzipSync("Z\n"), plain: Buffer.from("plain\n"), "plain.gz": gzipSync("wrong\n") };
  for (const [name, bytes] of Object.entries(files)) await writeFuseFile(fs, `/logs/${name}`, bytes);
  let stdout = "", stderr = "";
  const result = await createZmoreCommand({ maxDecodedBytes: 13 }).execute({
    command: "zmore", args: ["first", "second", "third", "plain"], fs, cwd: "/logs", env: {},
    stdin: toByteSource("unused\n"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, {
    exitCode: 0, stderr: "", stdout: "::::::::::::::\nfirst\n::::::::::::::\ngz\n" +
      "::::::::::::::\nsecond\n::::::::::::::\nz\n::::::::::::::\nthird\n::::::::::::::\nZ\n" +
      "::::::::::::::\nplain\n::::::::::::::\nplain\n",
  });
  for (const [name, bytes] of Object.entries(files)) assert.deepEqual(await readFuseFile(fs, `/logs/${name}`), new Uint8Array(bytes));
  await assert.rejects(resolveFusePath(fs, "/logs/first"), { code: "ENOENT" });
});
