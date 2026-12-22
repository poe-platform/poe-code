import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings: two 32x16 gray frames followed by two 16x16 frames at 4 fps.
const cases: {
  name: string; args: string[]; inputHex: string; files: Record<string, string>;
  expectedHex: string; expectedStatus: number; trace: string[]; logs: string[];
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/concat-unsafe.json.gz", import.meta.url))).toString());

for (const fixture of cases) {
  test(`${fixture.name} preserves native dimension validation and unscaled frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = { "/in": fixture.inputHex, ...fixture.files };
    for (const [path, hex] of Object.entries(inputs)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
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
    const output = await readFuseFile(fs, "/out").catch(error => {
      if (fixture.expectedStatus === 0 || error.code !== "ENOENT") throw error;
      return new Uint8Array();
    });
    assert.deepEqual(Buffer.from(output), Buffer.from(fixture.expectedHex, "hex"));
    for (const log of fixture.logs) assert.ok(stderr.includes(log), stderr);
    assert.deepEqual(stderr.split("\n").filter(line => line.includes("pts_time:"))
      .map(line => line.split("pts_time:")[1]!.trim().split(" ")[0]), fixture.trace);
    for (const [path, hex] of Object.entries(inputs)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(hex, "hex"));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
