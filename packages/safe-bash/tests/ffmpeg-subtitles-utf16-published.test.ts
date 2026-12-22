import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: BOM-less UTF-16LE fails demux discovery before output.
const cases: { name: string; args: string[]; inputHex: string; subtitleFiles: Record<string, string>; exitCode: number }[] =
  JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-subtitles-utf16.json.gz", import.meta.url))).toString());

for (const input of cases) {
  for (const bom of [false, true]) test(`bundled ${input.name}, BOM=${bom}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(input.inputHex, "hex");
    await writeFuseFile(fs, "/in", bytes);
    for (const [path, hex] of Object.entries(input.subtitleFiles)) {
      await writeFuseFile(fs, path, Buffer.from((bom ? "fffe" : "") + hex, "hex"));
    }
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      // BOM-marked SubRip is detected and decoded without a charenc override.
      command: "ffmpeg", args: bom ? input.args.map(arg => arg.replace(":charenc=UTF-16LE", "")) : input.args,
      fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected standard output"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, bom ? 0 : input.exitCode, stderr);
    if (bom) {
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, bytes.length);
      const frameBytes = bytes.length / 3;
      assert.ok(bytes.subarray(0, frameBytes).equals(output.subarray(0, frameBytes)), "before cue");
      assert.ok(!bytes.subarray(frameBytes, 2 * frameBytes).equals(output.subarray(frameBytes, 2 * frameBytes)), "active cue");
      assert.ok(bytes.subarray(2 * frameBytes).equals(output.subarray(2 * frameBytes)), "after cue");
    } else {
      assert.ok(stderr.includes("Invalid data found when processing input"), stderr);
      await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
    }
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}
