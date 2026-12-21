import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three primary frames and one secondary frame at 4 fps.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-lut2-stop.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; expectedHex: string;
}[];

for (const fixture of cases) {
  test(`bundled lut2 stops at secondary EOF: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, hex] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${path}`, Buffer.from(hex, "hex"));
    }
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expectedHex, "hex"));
    for (const [path, hex] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${path}`)), Buffer.from(hex, "hex"));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
