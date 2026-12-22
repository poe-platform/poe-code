import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 YUVA444P recordings at 16x12 and 24x16: six main frames
// at 4 fps, three secondary frames at 3 fps, and opacity 1/0.25 on each plane.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-blend-opacity.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; secondHex: string; expectedHex: string;
}[];

for (const recording of cases) {
  test(`bundled blend matches normal opacity ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recording.inputHex, "hex");
    const second = Buffer.from(recording.secondHex, "hex");
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", second);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(recording.expectedHex, "hex"));

    // Independent byte check also catches wrong frame pairing and changes to
    // unaffected color/alpha planes. Secondary EOF repeats its final frame.
    const [, , variant, component] = recording.name.split("/");
    const planeSize = input.length / (6 * 4);
    const frameSize = planeSize * 4;
    const expected = Buffer.from(input);
    if (variant === "active") {
      for (const [frame, secondary] of [0, 0, 1, 2, 2, 2].entries()) {
        for (let plane = 0; plane < 4; plane++) {
          if (component !== "all_opacity" && component !== `c${plane}_opacity`) continue;
          for (let pixel = 0; pixel < planeSize; pixel++) {
            const offset = frame * frameSize + plane * planeSize + pixel;
            const other = secondary * frameSize + plane * planeSize + pixel;
            expected[offset] = Math.floor((input[offset]! + 3 * second[other]!) / 4);
          }
        }
      }
    }
    assert.deepEqual(output, expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024, "admit the bounded WASM heap before processing");
    assert.equal(reserved, 0);
  });
}
