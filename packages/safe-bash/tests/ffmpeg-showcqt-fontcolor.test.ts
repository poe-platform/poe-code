import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import dejavuSans from "@poe-code/document-fonts/latin/DejaVuSans";
import { decodeFont } from "@poe-code/document-fonts/decode";

// Recorded FFmpeg 7.0.2 RGB24 frames with the same local DejaVu Sans font.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-showcqt-fontcolor.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; expected: string;
}[];

test("bundled showcqt evaluates fontcolor only within the axis band", async t => {
  const font = decodeFont(dejavuSans);
  assert.equal(createHash("sha256").update(font).digest("hex"),
    "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280");
  const outputs: Buffer[] = [];
  for (const fixture of cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/local.ttf", font);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(Buffer.compare(output, Buffer.from(fixture.expected, "hex")), 0, fixture.name);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  const [baseline, green] = outputs;
  const rowBytes = 384 * 3;
  assert.deepEqual(green!.subarray(0, 40 * rowBytes), baseline!.subarray(0, 40 * rowBytes));
  assert.deepEqual(green!.subarray(56 * rowBytes), baseline!.subarray(56 * rowBytes));
  let addedGreen = 0;
  for (let i = 40 * rowBytes + 1; i < 56 * rowBytes; i += 3) addedGreen += green![i]! - baseline![i]!;
  assert.equal(addedGreen, 168187);
});
