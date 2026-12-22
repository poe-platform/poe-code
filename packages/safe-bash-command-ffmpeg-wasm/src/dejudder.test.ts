import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings: twelve 32x16 gray frames at 4 fps, with
// setpts=PTS+floor(N/3). Cycles 2 and 4 preserve pixels but differ in timing.
const { cases } = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/dejudder.json.gz", import.meta.url))).toString()) as {
  cases: { name: string; args: string[]; inputHex: string; files: Record<string, string>;
    expectedStatus: number; expectedHex: string; trace: string[] }[];
};

for (const fixture of cases) {
  test(`${fixture.name} preserves every sample and the full irregular timestamp sequence`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    for (const [path, hex] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, fixture.expectedStatus, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex"));
    assert.deepEqual(output, input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const timestamps = stderr.split("\n").filter(line => line.includes("Parsed_showinfo") && line.includes("pts_time:"))
      .map(line => line.split("pts_time:")[1]!.trimStart().split(" ")[0]);
    assert.deepEqual(timestamps, fixture.trace);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
