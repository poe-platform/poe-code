import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-a3dscope-zpos.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: 64 stereo samples at 8 kHz, pitch=-20, yaw=10,
// length=4. Only zpos changes (0 / 0.5); default orientation hides its effect.
test("bundled a3dscope applies camera depth before tilted perspective projection", async t => {
  const outputs: Buffer[] = [];
  for (const fixture of fixtures) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.native, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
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
    assert.equal(output.length, 8 * 32 * 32 * 4);
    assert.equal(Buffer.compare(output, expected), 0, `${fixture.name}: native RGBA bytes`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak >= 512 * 1024 * 1024, "worker heap containing history and frames is accounted");
    assert.ok(checks > 1, "CPU budget remains checked");
    assert.equal(reserved, 0, "runtime memory is released");
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 1725);
});
