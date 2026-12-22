import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings with one filter thread. Complete YUV444P streams
// cover fade, custom A/B endpoints, half-tick offsets and primary-input EOF.
const fixtures: {
  name: string; args: string[]; inputHex: string; secondHex: string; expectedHex: string;
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-xfade-planar.json.gz", import.meta.url))).toString());

for (const fixture of fixtures) {
  test(`bundled xfade preserves every planar sample: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const first = Buffer.from(fixture.inputHex, "hex");
    const second = Buffer.from(fixture.secondHex, "hex");
    const expected = Buffer.from(fixture.expectedHex, "hex");
    await writeFuseFile(fs, "/in", first);
    await writeFuseFile(fs, "/in2", second);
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
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing YUV sample");
    const graph = fixture.args[fixture.args.indexOf("-filter_complex") + 1]!;
    if (graph.endsWith("expr=A")) assert.deepEqual(output, first);
    if (graph.endsWith("expr=B")) assert.deepEqual(output, second);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), first);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
