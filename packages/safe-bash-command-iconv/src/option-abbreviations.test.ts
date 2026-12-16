import assert from "node:assert/strict";
import test from "node:test";
import type { ByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./helpers.js";

// GNU iconv accepts unique long-option prefixes and uses the locale for empty names.
for (const args of [
  ["--from=UTF-8", "--to=ISO-8859-1"],
  ["--f", "UTF-8", "--t", "ISO-8859-1"],
  ["--from-code=UTF-8", "--to-code=ISO-8859-1"],
]) test(`converts with ${args.join(" ")}`, async () => {
  assert.deepEqual(await run(args, Buffer.from("café")), {
    exitCode: 0, stdoutHex: "636166e9", stderrHex: "",
  });
});

for (const [short, full] of [
  ["--l", "--list"], ["--h", "--help"], ["--u", "--usage"], ["--vers", "--version"],
  ["--s", "--silent"], ["--verb", "--verbose"],
] as const) test(`${short} matches ${full}`, async () => {
  assert.deepEqual(await run([short], Buffer.from("text")), await run([full], Buffer.from("text")));
});

test("abbreviated output writes only the requested virtual file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("café"));
  assert.deepEqual(await run(["--f=UTF-8", "--t=LATIN1", "--o=/output", "/input"], undefined, {}, { fs }), {
    exitCode: 0, stdoutHex: "", stderrHex: "",
  });
  assert.deepEqual(await readFuseFile(fs, "/input"), new TextEncoder().encode("café"));
  assert.deepEqual(await readFuseFile(fs, "/output"), Uint8Array.of(0x63, 0x61, 0x66, 0xe9));
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

for (const args of [["--v"], ["--ver"], ["--unknown"], ["--f"], ["--l=value"]]) {
  test(`rejects ${args.join(" ")} before I/O`, async () => {
    let reads = 0;
    const stdin: ByteSource = { async *[Symbol.asyncIterator]() { reads++; yield Uint8Array.of(65); } };
    const fs = createMemoryFuseFileSystem();
    const result = await run(["-o", "/output", ...args], undefined, {}, { fs, stdin });
    assert.equal(result.exitCode, 64);
    assert.equal(result.stdoutHex, "");
    assert.notEqual(result.stderrHex, "");
    assert.equal(reads, 0);
    assert.equal((await readFuseDirectory(fs, "/")).length, 0);
  });
}

for (const args of [
  ["-f", "", "-t", "UTF-8"], ["-f", "UTF-8", "-t", ""],
  ["--from-code=", "--to-code="], ["--from=", "--to="],
  ["-f", "//TRANSLIT", "-t", "//IGNORE"],
]) test(`empty encoding names select the UTF-8 locale: ${JSON.stringify(args)}`, async () => {
  assert.deepEqual(await run(args, Buffer.from("café"), {}, { env: { LC_ALL: "C.UTF-8" } }), {
    exitCode: 0, stdoutHex: "636166c3a9", stderrHex: "",
  });
});

for (const env of [{}, { LC_ALL: "C" }, { LC_ALL: "POSIX" }, { LC_ALL: "", LC_CTYPE: "C", LANG: "C.UTF-8" }]) {
  test(`empty destination retains ASCII defaults: ${JSON.stringify(env)}`, async () => {
    assert.deepEqual(await run(["-f", "UTF-8", "-t", ""], Buffer.from("café"), {}, { env }),
      await run(["-f", "UTF-8", "-t", "ASCII"], Buffer.from("café"), {}, { env }));
  });
}

test("empty destination preserves transliteration suffixes", async () => {
  assert.deepEqual(await run(["-f", "UTF-8", "-t", "//TRANSLIT"], Buffer.from("€")), {
    exitCode: 0, stdoutHex: "455552", stderrHex: "",
  });
});

test("empty encodings retain locale resource limits", async () => {
  const result = await run(["-f", "", "-t", ""], undefined, { limits: { maxArgumentBytes: 16 } }, {
    env: { LC_ALL: "C.UTF-8".repeat(3) },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdoutHex, "");
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "iconv: locale bytes limit exceeded\n");
});
