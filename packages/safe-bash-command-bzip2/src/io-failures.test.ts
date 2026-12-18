import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext } from "safe-bash-contracts";
import { chunks, run } from "./helpers.js";

for (const failure of ["stdout", "read", "file"] as const) {
  test(`bzip2 stops later operands and retires resources after ${failure} EIO`, async () => {
    const memory = createMemoryFuseFileSystem();
    const input = Buffer.from("first input\n");
    await writeFuseFile(memory, "/a", input);
    await writeFuseFile(memory, "/b", Buffer.from("later input\n"));
    await writeFuseFile(memory, "/b.bz2", Buffer.from("existing later output\n"));
    let lookups = 0, forgets = 0, opens = 0, releases = 0, reads = 0, writes = 0;
    let publications = 0, stagedChunks = 0, stagingClosed = 0;
    const names: string[] = [];
    const cleanups: (() => void | Promise<void>)[] = [];
    const fs: CommandContext["fs"] = {
      ...memory,
      async lookup(...args) {
        names.push(new TextDecoder().decode(args[1]));
        const entry = await memory.lookup(...args);
        lookups++;
        return entry;
      },
      async forget(ino, count) { forgets += count; return memory.forget(ino, count); },
      async open(...args) { const handle = await memory.open(...args); opens++; return handle; },
      async release(...args) { releases++; return memory.release(...args); },
      async read(...args) {
        reads++;
        if (failure === "read" && reads === 2) throw new FsError("EIO");
        return memory.read(...args);
      },
      async publish(parent, name, source, options) {
        publications++;
        const failing = async function* () {
          try {
            for await (const chunk of source) {
              stagedChunks++;
              yield chunk;
              throw new FsError("EIO");
            }
          } finally { stagingClosed++; }
        };
        return memory.publish!(parent, name, failing(), options);
      },
      async destroy() { assert.fail("borrowed filesystem was destroyed"); },
    };
    const result = await run("bzip2", [...(failure === "file" ? ["-f"] : ["-c"]), "/a", "/b"], chunks(), {
      fs,
      registerCleanup(cleanup) { cleanups.push(cleanup); },
      stdout: { async write() { if (++writes === 1 && failure === "stdout") throw new FsError("EIO"); } },
    });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr,
      "\nbzip2: I/O or other error, bailing out.  Possible reason follows.\n" +
      "bzip2: Input/output error\n" +
      `\tInput file = /a, output file = ${failure === "file" ? "/a.bz2" : "(stdout)"}\n`);
    assert.ok(!names.includes("b") && !names.includes("b.bz2"), names.join(", "));
    assert.equal(opens, 1);
    assert.equal(releases, opens);
    assert.equal(forgets, lookups);
    assert.equal(reads, 2);
    assert.equal(writes, failure === "stdout" ? 1 : 0);
    assert.equal(publications, failure === "file" ? 1 : 0);
    assert.equal(stagedChunks, publications);
    assert.equal(stagingClosed, publications);
    // Host cleanup may run again after command completion; ownership stays retired.
    for (const cleanup of cleanups) await cleanup();
    assert.equal(releases, opens);
    assert.equal(forgets, lookups);
    assert.equal(stagingClosed, publications);
    assert.deepEqual(Buffer.from(await readFuseFile(memory, "/a")), input);
    await assert.rejects(statFusePath(memory, "/a.bz2"), { code: "ENOENT" });
    assert.equal(Buffer.from(await readFuseFile(memory, "/b")).toString(), "later input\n");
    assert.equal(Buffer.from(await readFuseFile(memory, "/b.bz2")).toString(), "existing later output\n");
  });
}

test("bzip2 still processes a later operand after a missing input", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/b", Buffer.from("later input\n"));
  const result = await run("bzip2", ["/missing", "/b"], chunks(), { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "bzip2: Can't open input file /missing: No such file or directory.\n");
  await assert.rejects(statFusePath(fs, "/b"), { code: "ENOENT" });
  const decoded = await run("bzip2", ["-dc", "/b.bz2"], chunks(), { fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout.toString(), "later input\n");
});
