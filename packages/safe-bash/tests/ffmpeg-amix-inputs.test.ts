import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Mono PCM16 WAVs at 8 kHz, with eight samples each.
const inputs = [
  "e803d007b80b60f0401f803e0000e803",
  "0cfe18fc24fad00760f0c0e000000cfe",
  "fa00f401ee0218fcd007a00f0000fa00"
].map(pcm => Buffer.from("524946463400000057415645666d74201000000001000100401f0000803e0000020010006461746110000000" + pcm, "hex"));

async function run(args: string[], pipe = false) {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  try {
    for (const [index, bytes] of inputs.entries()) await writeFuseFile(fs, `/${index}.wav`, bytes);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-y", "-v", "error", ...args, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: pipe ? toByteSource(inputs[0]!) : toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    return { ...result, stderr: Buffer.concat(stderr).toString(), output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

for (const [filter, count] of [
  ["amix", 2],
  ["amix=inputs=2:duration=shortest,volume=0.5", 2],
  ["amix=inputs=3", 3]
] as const) {
  for (const pipe of [false, true]) {
    test(`bundled ffmpeg fills omitted amix inputs: ${filter}, stdin=${pipe}`, async () => {
      const files = inputs.slice(0, count).flatMap((_, index) => ["-i", pipe && index === 0 ? "pipe:0" : `/${index}.wav`]);
      const labeled = inputs.slice(0, count).map((_, index) => `[${index}:a]`).join("");
      const control = await run([...files, "-filter_complex", labeled + filter], pipe);
      assert.equal(control.exitCode, 0, control.stderr);
      assert.equal(control.output.length, 16);
      if (filter.includes("volume")) assert.equal(control.output.toString("hex"), "7d00fa0077010cfee803d00700007d00");
      for (const prefix of ["", "[0:a]"]) {
        const result = await run([...files, "-filter_complex", prefix + filter], pipe);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(result.output, control.output);
      }
    });
  }
}

for (const [prefix, labeled] of [
  ["[1:a]", "[1:a][0:a]"],
  ["[1:0]", "[1:0][0:a]"],
  ["[0:a]anullsink;[2:a]", "[0:a]anullsink;[2:a][1:a]"],
  ["[1:a]anull[a];[a]", "[1:a]anull[a];[a][0:a]"]
]) {
  test(`bundled ffmpeg retains explicit amix stream choices: ${prefix}`, async () => {
    const files = inputs.flatMap((_, index) => ["-i", `/${index}.wav`]);
    const filter = "amix@mix=2:weights=1 2";
    const control = await run([...files, "-filter_complex", labeled + filter]);
    const result = await run([...files, "-filter_complex", prefix + filter]);
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, control.output);
  });
}

for (const graph of ["amix", "[0:a]amix", "[0:a]anullsink;amix", "amix=inputs=3"]) {
  test(`bundled ffmpeg rejects unavailable amix inputs: ${graph}`, async () => {
    const result = await run(["-i", "/0.wav", "-filter_complex", graph]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("unlabeled input pad"), result.stderr);
  });
}

test("bundled ffmpeg requires one input for simple audio filters", async () => {
  const result = await run(["-i", "/0.wav", "-i", "/1.wav", "-af", "amix"]);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("exactly 1 input and 1 output"), result.stderr);
  assert.equal(result.output.toString(), "keep");
  const single = await run(["-i", "/0.wav", "-af", "amix=inputs=1"]);
  assert.equal(single.exitCode, 0, single.stderr);
  assert.deepEqual(single.output, inputs[0]!.subarray(44));
});
