import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: linear, bilinear and bicubic at half-pixel offsets
// [-0.5, 1.5, 3.5, 1.5, -0.5, -2.5], including every border pixel.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vidstabtransform-interpolation.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; files: Record<string, string>; expected: string;
}[];

for (const fixture of cases) test(`bundled vidstabtransform half-pixel interpolation: ${fixture.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  for (const [path, value] of Object.entries(fixture.files)) await writeFuseFile(fs, path, Buffer.from(value, "ascii"));
  let stderr = "", reserved = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expected, "hex"));
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});
