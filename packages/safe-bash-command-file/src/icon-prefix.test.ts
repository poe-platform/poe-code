import assert from "node:assert/strict";
import test from "node:test";
import type { ByteSource } from "safe-bash-contracts";
import { classify } from "./classify.js";
import { run } from "./helpers.js";

// A 64x64, 32-bit DIB icon: directory, BITMAPINFOHEADER, pixels and AND mask.
const icon = Buffer.alloc(16958);
icon.set(Buffer.from("00000100010040400000010020002842000016000000", "hex"));
icon.set(Buffer.from("28000000400000008000000001002000000000000042000000000000000000000000000000000000", "hex"), 22);

test("ICO MIME inspection closes stdin before requesting the raster", async () => {
  for (const [options, expected] of [
    [["--mime-type"], "image/vnd.microsoft.icon"],
    [["--mime-encoding"], "binary"],
    [["-i"], "image/vnd.microsoft.icon; charset=binary"],
  ] as const) {
    for (const split of [false, true]) {
      const chunks = split ? [icon.subarray(0, 21), icon.subarray(21, 64), icon.subarray(64)]
        : [icon.subarray(0, 64), icon.subarray(64)];
      let reads = 0, returns = 0;
      const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
        async next() { return { done: reads >= chunks.length, value: chunks[reads++]! }; },
        async return() { returns++; return { done: true, value: undefined }; },
      }; } };
      const result = await run(["-b", ...options, "-"], { limits: { maxSteps: split ? 180 : 160 } }, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${expected}\n`);
      assert.equal(reads, split ? 2 : 1);
      assert.equal(returns, 1);
    }
  }
});

test("ICO descriptions, keep-going and excluded magic inspect later entries", async () => {
  const directory = Buffer.from(icon.subarray(0, 38));
  directory.writeUInt16LE(2, 4);
  directory.set(icon.subarray(6, 22), 22);
  directory[22] = directory[23] = 32;
  for (const options of [[], ["--mime-type", "-k"], ["--mime-type", "-e", "soft"]]) {
    let completed = false;
    const stdin = (async function* () {
      yield directory.subarray(0, 33);
      yield directory.subarray(33);
      completed = true;
    })();
    const result = await run(["-b", ...options, "-"], {}, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(completed, true);
    if (!options.length) assert.equal(result.stdout, `${classify(directory, true).description}\n`);
  }
});

test("ICO short headers and sniff caps retain their classification", async () => {
  for (const length of [0, 4, 21, 22, 32]) {
    const bytes = icon.subarray(0, length);
    const result = await run(["-bi", "-"], {}, { stdin: (async function* () { yield bytes; })() });
    const expected = classify(bytes, true);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${bytes.length ? expected.mime : "application/x-empty"}; charset=${expected.encoding}\n`);
  }
  for (const maximum of [21, 22, 32, 33]) {
    for (const parameter of [false, true]) {
      let reads = 0, closed = false;
      const stdin = (async function* () {
        try { for (const byte of icon) { reads++; yield Uint8Array.of(byte); } }
        finally { closed = true; }
      })();
      const result = await run(["-bi", ...(parameter ? ["-P", `bytes=${maximum}`] : []), "-"],
        { limits: { maxSniffBytes: parameter ? 100 : maximum } }, { stdin });
      const expected = classify(icon.subarray(0, maximum), false);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${expected.mime}; charset=${expected.encoding}\n`);
      assert.equal(reads, maximum);
      assert.equal(closed, true);
    }
  }
});

test("ICO early completion preserves input, chunk and work limits", async () => {
  for (const mode of ["input", "chunk", "step"] as const) {
    let closed = false;
    const stdin = (async function* () {
      try { yield icon.subarray(0, 64); assert.fail("read beyond the budget"); }
      finally { closed = true; }
    })();
    const result = await run(["-b", "--mime-type", "-"], { limits: {
      maxInputBytes: mode === "input" ? 63 : 64,
      maxChunkBytes: mode === "chunk" ? 63 : 64,
      maxSteps: mode === "step" ? 40 : 128,
    } }, { stdin });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `file: ${mode} limit exceeded\n`);
    assert.equal(closed, true);
  }
});
