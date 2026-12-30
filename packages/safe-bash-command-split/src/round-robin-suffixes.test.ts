import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, files, run } from "./test-helpers.js";

for (const [count, start, width] of [[2, 9, 1], [3, 8, 1], [3, 98, 2]] as const) {
  for (const input of ["", "one\ntwo\nthree\nfour"]) {
    for (const named of [false, true]) {
      for (const existing of [false, true]) {
        test(`round-robin preserves files on suffix exhaustion: ${count}/${start}/${width}, input=${input.length}, named=${named}, existing=${existing}`, async () => {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/sentinel", Buffer.from("untouched\n"));
          if (named) await writeFuseFile(fs, "/input", Buffer.from(input));
          if (existing) {
            for (let suffix: number = start; suffix < 10 ** width; suffix++) {
              await writeFuseFile(fs, `/p_${suffix}`, Buffer.from(`keep ${suffix}\n`));
            }
          }
          const before = await files(fs);
          const result = await run(["-n", `r/${count}`, `--numeric-suffixes=${start}`, "-a", String(width), named ? "input" : "-", "p_"],
            chunks(Buffer.from(input), 2, true), {}, { fs });
          assert.equal(result.exitCode, 1);
          assert.equal(result.stdout, "");
          assert.equal(result.stderr, "split: output file suffixes exhausted\n");
          assert.deepEqual(await files(fs), before);
        });
      }
    }
  }
}

test("round-robin accepts an exactly sufficient numeric suffix range", async () => {
  for (const input of ["", "one\ntwo\nthree\nfour"]) {
    const result = await run(["-n", "r/2", "--numeric-suffixes=8", "-a1"], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await files(result.fs), {
      x8: Buffer.from(input ? "one\nthree\n" : "").toString("hex"),
      x9: Buffer.from(input ? "two\nfour" : "").toString("hex"),
    });
  }
});

test("selected and elided round-robin chunks do not require every suffix", async () => {
  for (const input of ["", "one\n"]) {
    const elided = await run(["-e", "-n", "r/3", "--numeric-suffixes=9", "-a1"], input);
    assert.equal(elided.exitCode, 0, elided.stderr);
    assert.deepEqual(await files(elided.fs), input ? { x9: Buffer.from(input).toString("hex") } : {});
  }
  const selected = await run(["-n", "r/2/3", "--numeric-suffixes=9", "-a1"], "one\ntwo\nthree\nfour\nfive");
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(selected.stdout, "two\nfive");
  assert.deepEqual(await files(selected.fs), {});
});

test("huge round-robin suffix shortages fail before reading input or creating pieces", async () => {
  let read = false;
  const input = (async function* () { read = true; yield Buffer.from("one\n"); })();
  const result = await run(["-n", "r/9007199254740993", "--numeric-suffixes=9999999999999999", "-a16"], input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "split: output file suffixes exhausted\n");
  assert.equal(read, false);
  assert.deepEqual(await files(result.fs), {});
});
