import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings: five 32x16 gray main frames and two 8x8 templates.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/xcorrelate-eof.json.gz", import.meta.url))).toString()) as {
  repeatlast: number; args: string[]; inputHex: string; files: Record<string, string>;
  expectedHex: string; expectedStatus: number; trace: string[];
}[];

for (const fixture of fixtures) {
  test(`xcorrelate secondary=all preserves main frames after EOF with repeatlast=${fixture.repeatlast}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    for (const [path, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, fixture.expectedStatus, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex"));
    assert.equal(output.length, 5 * 32 * 16);
    const tail = 2 * 32 * 16;
    if (fixture.repeatlast === 0) assert.deepEqual(output.subarray(tail), input.subarray(tail));
    else assert.notDeepEqual(output.subarray(tail), input.subarray(tail));
    assert.deepEqual(stderr.split("\n").filter(line => line.includes("Parsed_showinfo") && line.includes("pts_time:"))
      .map(line => line.split("pts_time:")[1]!.trimStart().split(" ")[0]), fixture.trace);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    for (const [path, hex] of Object.entries(fixture.files)) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(hex, "hex"));
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
