import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type FuseFileSystem } from "safe-bash-contracts";
import { run } from "./helpers.js";

const args = ["-f", "UTF-8", "-t", "UTF-8", "-o", "/result"];

for (const existing of [false, true]) {
  for (const source of ["empty stdin", "empty file", "UTF-16 BOM", "invalid byte", "valid byte"]) {
    test(`${source} ${existing ? "preserves or replaces" : "creates only nonempty"} output`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (existing) await writeFuseFile(fs, "/result", Buffer.from("KEEP"));
        if (source === "empty file") await writeFuseFile(fs, "/input", new Uint8Array());
        const input = source === "UTF-16 BOM" ? Uint8Array.of(0xff, 0xfe)
          : source === "invalid byte" ? Uint8Array.of(0xff)
          : source === "valid byte" ? Uint8Array.of(65) : new Uint8Array();
        const result = await run([
          "-f", source === "UTF-16 BOM" ? "UTF-16" : "UTF-8", "-t", "UTF-8", "-o", "/result",
          ...(source === "empty file" ? ["/input"] : []),
        ], input, {}, { fs });
        assert.equal(result.exitCode, source === "invalid byte" ? 1 : 0);
        assert.equal(result.stdoutHex, "");
        assert.equal(Buffer.from(result.stderrHex, "hex").toString(), source === "invalid byte"
          ? "iconv: illegal input sequence at position 0\n" : "");
        if (source === "valid byte" || existing) {
          assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), source === "valid byte" ? "A" : "KEEP");
        } else {
          await assert.rejects(readFuseFile(fs, "/result"), (error: unknown) => error instanceof FsError && error.code === "ENOENT");
        }
      } finally { await fs.destroy(); }
    });
  }
}

for (const path of ["", "/missing/result"]) test(`opens invalid destination ${JSON.stringify(path)} only for converted bytes`, async () => {
  const options = ["-f", "UTF-8", "-t", "UTF-8", "-o", path];
  assert.deepEqual(await run(options), { exitCode: 0, stdoutHex: "", stderrHex: "" });
  const result = await run(options, Uint8Array.of(65));
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), `iconv: cannot open output file \`${path}': No such file or directory\n`);
});

test("checks the output byte budget before acquiring the destination", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/result", Buffer.from("KEEP"));
  try {
    const result = await run(args, Uint8Array.of(65, 66), { limits: { maxOutputBytes: 1 } }, { fs: memory });
    assert.equal(result.exitCode, 1);
    assert.match(Buffer.from(result.stderrHex, "hex").toString(), /output bytes/);
    assert.equal(Buffer.from(await readFuseFile(memory, "/result")).toString(), "KEEP");
  } finally { await memory.destroy(); }
});

test("consumer cancellation before the first converted bytes never acquires the destination", async () => {
  const consumer = new AbortController();
  const reason = new Error("consumer stopped");
  let acquisitions = 0;
  await assert.rejects(run(args, undefined, {}, {
    get fs(): never { acquisitions++; throw new Error("unexpected filesystem access"); },
    stdin: { async *[Symbol.asyncIterator]() { consumer.abort(reason); yield Uint8Array.of(65); } },
    stdout: { async write() { assert.fail("unexpected stdout"); },
      ownedOutput: { consumerClosed: consumer.signal, async write() { assert.fail("unexpected stdout"); } } },
  }), error => error === reason);
  assert.equal(acquisitions, 0);
});

for (const failure of ["none", "conversion", "write", "flush"] as const) {
  test(`acquired destination drains writes and closes exactly once after ${failure}`, async () => {
    const memory = createMemoryFuseFileSystem();
    let writes = 0, releases = 0;
    const fs: FuseFileSystem = { ...memory,
      async write(...params) {
        writes++;
        if (failure === "write") throw new FsError("EIO");
        return memory.write!(...params);
      },
      async flush(...params) {
        if (failure === "flush") throw new FsError("EIO");
        return memory.flush!(...params);
      },
      async release(...params) { releases++; return memory.release(...params); },
    };
    try {
      const result = await run(args, undefined, {}, { fs,
        stdin: { async *[Symbol.asyncIterator]() {
          yield Uint8Array.of(65);
          assert.equal(writes, 1, "the first write must complete before reading more input");
          yield Uint8Array.of(failure === "conversion" ? 255 : 66);
        } },
      });
      assert.equal(result.exitCode, failure === "none" ? 0 : 1);
      assert.equal(releases, 1);
      assert.equal(result.stdoutHex, "");
      assert.equal(Buffer.from(result.stderrHex, "hex").toString(), failure === "none" ? ""
        : failure === "conversion" ? "iconv: illegal input sequence at position 1\n"
        : "iconv: error while writing output: Input/output error\n");
      if (failure === "none" || failure === "conversion") {
        assert.equal(Buffer.from(await readFuseFile(memory, "/result")).toString(), failure === "none" ? "AB" : "A");
      }
    } finally { await memory.destroy(); }
  });
}
