import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "../tests/helpers.js";

// Recorded XZ Utils 5.4.5 result: stdout "hello\n", corruption diagnostic, exit 1.
const corrupt = Buffer.from("/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAFaGVsbG8KAAAApWCX8ZT2/eAAAR4GwS+kHR+2830BAAABAARZWg==", "base64");

for (const size of [corrupt.length, 7, 1]) {
  test(`xz -dc preserves stdout on footer corruption with ${size}-byte input chunks`, async () => {
    const result = await run("xz", ["-dc"], (async function* () {
      for (let offset = 0; offset < corrupt.length; offset += size) yield corrupt.subarray(offset, offset + size);
    })());
    assert.equal(result.stdout.toString(), "hello\n");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "xz: invalid compressed data or codec memory limit exceeded\n");
  });
}

for (const existing of [false, true]) {
  test(`xz footer failure preserves input and ${existing ? "existing" : "absent"} named output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/input.xz", corrupt);
    if (existing) await writeFuseFile(fs, "/input", Buffer.from("keep me"));
    const result = await run("xz", ["-df", "/input.xz"], undefined, { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.match(result.stderr, /invalid compressed data/);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.xz")), corrupt);
    const names = (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort();
    assert.deepEqual(names, existing ? ["input", "input.xz"] : ["input.xz"]);
    if (existing) assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "keep me");
  });
}
