import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded twice with single-thread FFmpeg 7.0.2: 256 stereo PCM16 samples at 8 kHz.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-avectorscope-draw.json.gz", import.meta.url
))).toString()) as { inputHex: string; examples: { args: string[]; hex: string }[] };

test("bundled avectorscope joins successive stereo positions with native RGBA fade and contrast", async t => {
  const input = Buffer.from(fixture.inputHex, "hex");
  const outputs: Buffer[] = [];
  for (const example of fixture.examples) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: example.args, fs, cwd: "/", env: {},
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
    const expected = Buffer.from(example.hex, "hex");
    assert.equal(output.length, 8 * 32 * 32 * 4);
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1,
      "first differing native RGBA byte, including line endpoints and fading between frames");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "checks the caller budget during processing");
    assert.ok(peak >= 512 * 1024 * 1024, "accounts for the worker heap containing live frames");
    assert.equal(reserved, 0, "releases runtime memory");
    outputs.push(output);
  }
  assert.equal(outputs[0]!.filter((value, index) => value !== outputs[1]![index]).length, 3231,
    "line mode connects points that dot mode leaves separate");
});
