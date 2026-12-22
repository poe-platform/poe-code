import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings: ten 16x16 gray main frames at 10 fps and six
// secondary frames at 3 fps. The secondary outlasts the main in both cases.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/hysteresis-repeatlast.json.gz", import.meta.url))).toString()) as {
  repeatlast: number; args: string[]; inputHex: string; files: Record<string, string>; expectedHex: string;
}[];

for (const fixture of fixtures) {
  test(`hysteresis shortest=1 schedules ${fixture.repeatlast ? "both inputs" : "only main timestamps"} with repeatlast=${fixture.repeatlast}`, async t => {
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
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex"));
    assert.equal(output.length, (fixture.repeatlast ? 12 : 10) * 16 * 16);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    for (const [path, hex] of Object.entries(fixture.files)) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(hex, "hex"));
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
