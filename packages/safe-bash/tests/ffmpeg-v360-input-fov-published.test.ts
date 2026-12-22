import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: three gray frames at 32x16, 40x20 and 48x24. Output FOV
// stays at 100x60 degrees; input FOV changes independently to 230 or 125.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-v360-input-fov.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; input: string; output: string;
}[];

for (const fixture of fixtures) {
  test(`bundled v360 preserves independent input fields of view: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.input, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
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
    assert.equal(output.length, input.length);
    assert.deepEqual(output, Buffer.from(fixture.output, "hex"));
    if (fixture.name.endsWith("/active")) {
      const baseline = fixtures.find(item => item.name === fixture.name.replace("/active", "/baseline"))!;
      assert.notDeepEqual(output, Buffer.from(baseline.output, "hex"));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
