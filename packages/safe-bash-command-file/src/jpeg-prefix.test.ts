import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { run } from "./helpers.js";

const jpeg = Buffer.from("ffd8fffe000f4c61766336312e332e31303000ffdb0043000804040404040505050505050606060606060606060606060607070708080807070706060707080808080909090808080809090a0a0a0c0c0b0b0e0e0e111114ffc4004d000101000000000000000000000000000000050101010100000000000000000000000000000506100100000000000000000000000000000000110100000000000000000000000000000000ffc00011080008001003011200021200031200ffda000c03010002110311003f0082334238000fffd9", "hex");

test("JPEG MIME output still completes after the signature prefix", async () => {
  for (const [options, stdout] of [
    [["--mime-type"], "image/jpeg\n"],
    [["--mime-encoding"], "binary\n"],
    [["-i"], "image/jpeg; charset=binary\n"],
  ] as const) {
    let closed = false;
    const stdin = (async function* () {
      try {
        yield jpeg.subarray(0, 33);
        assert.fail("MIME output must not request frame metadata or raster bytes");
      } finally { closed = true; }
    })();
    const result = await run(["-b", ...options, "-"], { limits: { maxSteps: 160 } }, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(closed, true);
  }
});

test("JPEG human descriptions read fragmented headers within sniff and parameter caps", async () => {
  for (const maximum of [4, 32, 33, 100, 180, jpeg.length]) {
    for (const parameter of [false, true]) {
      let reads = 0, closed = false;
      const stdin = (async function* () {
        try { for (const byte of jpeg) { reads++; yield Uint8Array.of(byte); } }
        finally { closed = true; }
      })();
      const result = await run(["-b", ...(parameter ? ["-P", `bytes=${maximum}`] : []), "-"],
        { limits: { maxSniffBytes: parameter ? 1000 : maximum } }, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${classify(jpeg.subarray(0, maximum), false).description}\n`);
      assert.equal(reads, maximum);
      assert.equal(closed, true);
    }
  }
});

test("JPEG metadata inspection retains input, chunk and work limits", async () => {
  for (const limit of ["input", "chunk", "step"] as const) {
    const result = await run(["-b", "-"], { limits: {
      maxInputBytes: limit === "input" ? 33 : 1000,
      maxChunkBytes: limit === "chunk" ? 33 : 1000,
      maxSteps: limit === "step" ? 160 : 10000,
    } }, { stdin: (async function* () { yield jpeg.subarray(0, 33); yield jpeg.subarray(33); })() });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `file: ${limit} limit exceeded\n`);
  }
});
