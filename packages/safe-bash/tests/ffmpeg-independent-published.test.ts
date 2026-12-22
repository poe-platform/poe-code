import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: independent scale/null branches in both map orders,
// with rawvideo and framecrc outputs, plus each branch's standalone control.
const fixture: {
  inputHex: string;
  secondHex?: string;
  name: string; args: string[]; expectedMainFile: string; expectedSecondFile: string | null;
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-independent.json.gz", import.meta.url))).toString());

for (const recording of fixture) {
  test(`bundled ffmpeg ${recording.name} preserves independent output ownership`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recording.inputHex, "hex");
    const second = recording.secondHex ? Buffer.from(recording.secondHex, "hex") : undefined;
    await writeFuseFile(fs, "/in", input);
    if (second) await writeFuseFile(fs, "/in2", second);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(recording.expectedMainFile, "hex"));
    if (recording.expectedSecondFile !== null) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out2")), Buffer.from(recording.expectedSecondFile, "hex"));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    if (second) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
