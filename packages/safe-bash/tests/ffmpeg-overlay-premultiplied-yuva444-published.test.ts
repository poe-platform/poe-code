import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six translucent YUVA444P main frames at 4 fps
// and three premultiplied foreground frames at 3 fps, at 8x8 and 16x16.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-overlay-premultiplied-yuva444.json.gz", import.meta.url
))).toString()) as { name: string; args: string[]; inputHex: string; secondHex: string; outputHex: string }[];

for (const fixture of cases) {
  test(`bundled premultiplied overlay accounts for translucent main alpha: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const main = Buffer.from(fixture.inputHex, "hex");
    const overlay = Buffer.from(fixture.secondHex, "hex");
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/in2", overlay);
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
    assert.deepEqual(output, Buffer.from(fixture.outputHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), overlay);
    assert.ok(peak >= main.length + overlay.length + output.length);
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
  });
}
