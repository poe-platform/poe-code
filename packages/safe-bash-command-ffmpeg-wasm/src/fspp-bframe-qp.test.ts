import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixture from "./fixtures/fspp-bframe-qp.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

test("fspp uses B-frame quantizers only when requested", async t => {
  // Recorded FFmpeg 7.0.2 MPEG-2 input and exact output hashes. Width 192
  // exercises the BLOCKSZ=12 threshold update loop that width 64 skips.
  const outputs: Buffer[] = [];
  for (const recording of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, recording.outputBytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), recording.sha256, recording.name);
    const frameBytes = 192 * 64 * 3 / 2;
    assert.deepEqual(Array.from({ length: 10 }, (_, index) => createHash("sha256")
      .update(output.subarray(index * frameBytes, (index + 1) * frameBytes)).digest("hex")), recording.frames);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > input.length && peak <= 514 * 1024 * 1024, "bounded runtime and transfer buffers");
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  const [cached, perFrame] = outputs;
  assert.ok(cached && perFrame);
  assert.equal(cached.reduce((count, value, index) => count + Number(value !== perFrame[index]), 0), 98027);
  assert.deepEqual(fixture.cases[0]!.frames.map((hash, index) => hash !== fixture.cases[1]!.frames[index]),
    [false, true, true, false, true, true, false, true, true, false]);
});
