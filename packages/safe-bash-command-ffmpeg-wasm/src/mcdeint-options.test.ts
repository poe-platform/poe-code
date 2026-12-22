import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Fixed single-threaded FFmpeg 7.0.2 recordings, four YUV444P frames per case.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/mcdeint-options.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string[]> };
  expected: string;
}[];

for (const { case: fixture, expected } of cases) {
  test(`bundled ${fixture.name} matches every recorded plane`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.files["0"]![0]!, "hex");
    await writeFuseFile(fs, "/0", input);
    for (const control of [false, true]) {
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", ...fixture.args.map(arg => control && arg.startsWith("[0:v]") ? "[0:v]null[v]" : arg)],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const reference = control ? input : Buffer.from(expected, "hex");
      assert.equal(output.length, reference.length);
      assert.ok(output.equals(reference), `recorded bytes differ (null control: ${control})`);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    }
  });
}
