import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBzip2Command } from "../../src/commands/bzip2/index.js";
import { createCommandArguments, FsError, toByteSource } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled bzip2 stops before later operands after an opened input fails", async () => {
  const memory = createMemoryFuseFileSystem();
  for (const path of ["/a", "/b"]) await writeFuseFile(memory, path, new TextEncoder().encode(path));
  let opens = 0, reads = 0, releases = 0;
  const errors: Uint8Array[] = [];
  const result = await createBzip2Command().execute({
    command: "bzip2", args: createCommandArguments(["/a", "/b"]).args, cwd: "/", env: {},
    fs: {
      ...memory,
      async open(...args) { opens++; return memory.open(...args); },
      async read(...args) { if (++reads === 1) throw new FsError("EIO"); return memory.read(...args); },
      async release(...args) { releases++; return memory.release(...args); },
    },
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("file compression must not write stdout"); } },
    stderr: { async write(chunk) { errors.push(chunk.slice()); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.concat(errors).toString(),
    "\nbzip2: I/O or other error, bailing out.  Possible reason follows.\n" +
    "bzip2: Input/output error\n\tInput file = /a, output file = /a.bz2\n");
  assert.equal(opens, 1);
  assert.equal(reads, 1);
  assert.equal(releases, 1);
  for (const path of ["/a", "/b"]) {
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, path)), path);
    await assert.rejects(statFusePath(memory, path + ".bz2"), { code: "ENOENT" });
  }
});
