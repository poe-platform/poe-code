import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./helpers.js";

for (const to of ["GB18030", "UTF-7", "ISO-2022-JP"]) {
  test(`${to} includes final shift bytes in its output budget`, async () => {
    const args = ["-f", "UTF-8", "-t", to];
    const input = Buffer.from("日本語");
    const expected = await run(args, input);
    assert.equal(expected.exitCode, 0);
    const length = expected.stdoutHex.length / 2;
    assert.deepEqual(await run(args, input, { limits: { maxOutputBytes: length } }), expected);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    const limited = await run([...args, "-o", "/out"], input, { limits: { maxOutputBytes: length - 1 } }, { fs });
    assert.equal(limited.exitCode, 1);
    assert.equal(Buffer.from(limited.stderrHex, "hex").toString(), "iconv: output bytes limit exceeded\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"),
      to === "GB18030" ? Buffer.from("KEEP").toString("hex") : expected.stdoutHex.slice(0, to === "UTF-7" ? -2 : -6));
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    const invalid = await run([...args, "-o", "/out"], Uint8Array.of(255), {}, { fs });
    assert.equal(invalid.exitCode, 1);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
  });
}

for (const from of ["UTF-7", "ISO-2022-JP"]) {
  test(`${from} bounds shift-only input and releases its producer`, async () => {
    let closed = false;
    const result = await run(["-f", from, "-t", "UTF-8"], undefined, { limits: { maxWork: 500 } }, {
      stdin: { async *[Symbol.asyncIterator]() {
        try { for (;;) yield Buffer.from(from === "UTF-7" ? "+-" : "\x1b$B"); }
        finally { closed = true; }
      } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "iconv: work limit exceeded\n");
    assert.equal(closed, true);
  });

  test(`${from} retains bounded memory across a long shifted run`, async () => {
    const encoded = await run(["-f", "UTF-8", "-t", from], Buffer.from("日本語".repeat(40)));
    const chunk = Buffer.from(encoded.stdoutHex, "hex");
    let output = 0;
    const result = await run(["-f", from, "-t", "UTF-8"], undefined, { limits: { maxBufferedBytes: 40_000 } }, {
      stdin: { async *[Symbol.asyncIterator]() { for (let i = 0; i < 100; i++) yield chunk; } },
      stdout: { async write(bytes) { output += bytes.length; } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderrHex, "");
    assert.equal(output, Buffer.byteLength("日本語") * 40 * 100);
  });
}
