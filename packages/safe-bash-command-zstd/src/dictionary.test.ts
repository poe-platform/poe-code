import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

const dictionary = Buffer.from("shared dictionary content with repeated structured fields and values ".repeat(100));
const input = dictionary.subarray(100, 500);

test("dictionary files enable compression and decoding through every zstd alias", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/dict", dictionary);
  const encoded = await run("zstd", ["-D/dict", "-c"], chunks(input), { fs });
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.equal(encoded.stderr, "");
  for (const name of ["zstd", "unzstd", "zstdcat"]) {
    const decoded = await run(name, ["-dc", "-D", "/dict"], chunks(encoded.stdout), { fs });
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(decoded.stdout, input);
    assert.equal((await run(name, ["-dc"], chunks(encoded.stdout), { fs })).exitCode, 1);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dict")), dictionary);
});

test("patch-from writes a patch and restores the target without changing its base", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/base", dictionary);
  await writeFuseFile(fs, "/target", input);
  const encoded = await run("zstd", ["--patch-from=/base", "/target", "-o", "/patch"], chunks(), { fs });
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.equal(encoded.stdout.length, 0);
  const decoded = await run("zstd", ["-d", "--patch-from", "/base", "/patch", "-o", "/restored"], chunks(), { fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/restored")), input);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/base")), dictionary);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), input);
});

test("training publishes a usable dictionary, honors its ID, and preserves samples", async () => {
  const fs = createMemoryFuseFileSystem();
  const samples = Array.from({ length: 64 }, (_, i) => Buffer.from(JSON.stringify({
    name: `sample ${i}`, category: i % 4, message: "shared structured event payload with some different values", values: [i, i * 3, i + 7],
  })));
  for (const [i, sample] of samples.entries()) await writeFuseFile(fs, `/sample${i}`, sample);
  const args = ["--train", "--maxdict=1024", "--dictID=42", ...samples.map((_, i) => `/sample${i}`)];
  const trained = await run("zstd", args, chunks(), { fs });
  assert.equal(trained.exitCode, 0, trained.stderr);
  assert.equal(trained.stdout.length, 0);
  const dict = await readFuseFile(fs, "/dictionary");
  assert.deepEqual([...dict.subarray(0, 8)], [0x37, 0xa4, 0x30, 0xec, 42, 0, 0, 0]);
  const encoded = await run("zstd", ["-c", "-Ddictionary"], chunks(samples[0]!), { fs });
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  const decoded = await run("zstdcat", ["-Ddictionary"], chunks(encoded.stdout), { fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(decoded.stdout, samples[0]);
  const anonymous = await run("zstd", ["-c", "-Ddictionary", "--no-dictID"], chunks(samples[0]!), { fs });
  assert.equal(anonymous.exitCode, 0, anonymous.stderr);
  assert.equal(anonymous.stdout[4]! & 3, 0);
  assert.equal((await run("zstd", args, chunks(), { fs })).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/dictionary"), dict);
  for (const [i, sample] of samples.entries()) assert.deepEqual(Buffer.from(await readFuseFile(fs, `/sample${i}`)), sample);
});

test("missing dictionaries and failed training preserve existing output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", input);
  await writeFuseFile(fs, "/sample", Buffer.from("too small"));
  for (const args of [["-Dmissing", "-f", "-o", "/output"], ["--train", "/sample", "-f", "-o", "/output"]]) {
    const result = await run("zstd", args, chunks(input), { fs });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout.length, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output")), input);
  }
});

test("recorded Zstandard 1.5.7 dictionaries and patches decode exactly", async () => {
  const { default: reference } = await import("./dictionary-cases.json", { with: { type: "json" } });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/dict", Buffer.from(reference.dictionary, "base64"));
  await writeFuseFile(fs, "/base", Buffer.from(reference.patchBase.repeat(100)));
  for (const [args, frame, expected] of [
    [["-dc", "-D/dict"], reference.frame, reference.input],
    [["-dc", "--patch-from=/base"], reference.patch, reference.patchInput],
  ] as const) {
    const result = await run("zstd", args, chunks(Buffer.from(frame, "hex")), { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.toString(), expected);
  }
});

test("dictionary and training reads honor the invocation input budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/dict", dictionary);
  for (const args of [["-c", "-D/dict"], ["--train", "/dict"]]) {
    const failure = new Error("input budget exhausted");
    await assert.rejects(run("zstd", args, chunks(input), {
      fs, inputBudget: { maxBytes: 10, check(total) { if (total > 10) throw failure; } },
    }), error => error === failure);
  }
});

test("dictionary training cannot replace a sample", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", input);
  const result = await run("zstd", ["--train", "/sample", "-fo/sample"], chunks(), { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/sample")), input);
});

test("compression cannot overwrite its dictionary or patch base", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/dict", dictionary);
  for (const args of [["-D/dict"], ["--patch-from=/dict", "--stream-size=400"]]) {
    const result = await run("zstd", [...args, "-fo/dict"], chunks(input), { fs });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dict")), dictionary);
  }
});
