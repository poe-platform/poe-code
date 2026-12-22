import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-perspective-eval.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: three gray frames at 16x12 and 24x16, eval=0/1.
for (let index = 0; index < fixtures.length; index += 2) {
  const initial = fixtures[index]!;
  const perFrame = fixtures[index + 1]!;
  test(`bundled perspective reevaluates x0=in: ${perFrame.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(initial.input, "base64"));
    assert.deepEqual(inflateSync(Buffer.from(perFrame.input, "base64")), input);
    await writeFuseFile(fs, "/in", input);
    const outputs: Buffer[] = [];
    for (const fixture of [initial, perFrame]) {
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", ...fixture.args], fs, cwd: "/", env: {},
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
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, inflateSync(Buffer.from(fixture.output, "base64")));
      assert.equal(output.length, input.length, "retains all three frames");
      assert.ok(peak >= 512 * 1024 * 1024, "accounts for bounded runtime and frame storage");
      assert.ok(checks > 1, "checks the execution budget while processing");
      assert.equal(reserved, 0, "releases runtime memory");
      outputs.push(output);
    }
    const frameBytes = input.length / 3;
    assert.deepEqual(outputs[0]!.subarray(0, frameBytes), outputs[1]!.subarray(0, frameBytes));
    for (let frame = 1; frame < 3; frame++) {
      assert.notDeepEqual(
        outputs[0]!.subarray(frame * frameBytes, (frame + 1) * frameBytes),
        outputs[1]!.subarray(frame * frameBytes, (frame + 1) * frameBytes),
        `frame ${frame + 1} must use its changing input frame number`
      );
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
