import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Eight mono PCM16 samples at 8 kHz per input.
const inputs = [
  "e803d007b80b60f0401f803e0000e803",
  "0cfe18fc24fad00760f0c0e000000cfe",
  "fa00f401ee0218fcd007a00f0000fa00"
].map(pcm => Buffer.from("524946463400000057415645666d74201000000001000100401f0000803e0000020010006461746110000000" + pcm, "hex"));

async function run(graph: string, count = 2, pipe = false, simple = false) {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  try {
    for (const [index, bytes] of inputs.slice(0, count).entries()) await writeFuseFile(fs, `/${index}.wav`, bytes);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-y", "-v", "error",
        ...inputs.slice(0, count).flatMap((_, index) => ["-i", pipe && index === 0 ? "pipe:0" : `/${index}.wav`]),
        simple ? "-af" : "-filter_complex", graph, "-f", "s16le", "/out"],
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

for (const pipe of [false, true]) {
  test(`bundled ffmpeg binds unlabeled join inputs (stdin=${pipe})`, async () => {
    const filter = "join=inputs=2:channel_layout=stereo";
    const control = await run("[0:a][1:a]" + filter, 2, pipe);
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(control.output.toString("hex"), "e8030cfed00718fcb80b24fa60f0d007401f60f0803ec0e000000000e8030cfe");
    for (const prefix of ["", "[0:a]"]) {
      const result = await run(prefix + filter, 2, pipe);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, control.output);
    }
  });
}

for (const [partial, explicit, filter, count] of [
  ["[1:a]", "[1:a][0:a]", "join", 2],
  ["[1:0]", "[1:0][0:a]", "join", 2],
  ["[0:a]anullsink;[2:a]", "[0:a]anullsink;[2:a][1:a]", "join@stereo=2:stereo:0.0-FR|1.0-FL", 3],
  ["", "[0:a][1:a][2:a]", "join=inputs=3:channel_layout=stereo:map=0.0-FL|2.0-FR", 3]
] as const) {
  test(`bundled ffmpeg preserves join stream choices and channel mapping: ${partial}${filter}`, async () => {
    const control = await run(explicit + filter, count);
    const result = await run(partial + filter, count);
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(control.output.length, 32);
    assert.deepEqual(result.output, control.output);
  });
}

for (const [graph, count] of [["join", 1], ["[0:a]join", 1], ["[0:a]anullsink;join", 2], ["join=inputs=3", 2]] as const) {
  test(`bundled ffmpeg rejects exhausted join inputs: ${graph}`, async () => {
    const result = await run(graph, count);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("unlabeled input pad"), result.stderr);
  });
}

test("bundled ffmpeg keeps simple join filters restricted to one input", async () => {
  const result = await run("join", 2, false, true);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("exactly 1 input and 1 output"), result.stderr);
  assert.equal(result.output.toString(), "keep");
  const single = await run("join=inputs=1:channel_layout=mono", 1, false, true);
  assert.equal(single.exitCode, 0, single.stderr);
  assert.deepEqual(single.output, inputs[0]!.subarray(44));
});
