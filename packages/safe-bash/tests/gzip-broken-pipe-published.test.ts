import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createGzipCommand } from "../src/commands/gzip/index.js";

for (const flag of ["-l", "-dc"]) {
  test(`bundled gzip ${flag} stops silently when stdout closes`, async t => {
    const memory = createMemoryFuseFileSystem();
    t.after(() => memory.destroy());
    const member = Buffer.from("1f8b0800000000000003cb48cdc9c9e7020020303a3606000000", "hex");
    await writeFuseFile(memory, "/a.gz", member);
    await writeFuseFile(memory, "/b.gz", member);
    let opens = 0, writes = 0, stderr = "";
    const fs: FuseFileSystem = { ...memory,
      async open(...args) { opens++; return memory.open(...args); },
    };
    const result = await createGzipCommand().execute({
      command: "gzip", args: [flag, "/a.gz", "/b.gz"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() { writes++; throw new FsError("EPIPE"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 141);
    assert.equal(stderr, "");
    assert.equal(writes, 1);
    assert.equal(opens, 1);
  });
}
