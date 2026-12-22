import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 gray frames and ASCII motion records.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vidstabdetect-contrast.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; files: Record<string, string>;
  expected: string; motion: string;
}[];

for (const fixture of cases) test(`bundled vidstabdetect mincontrast: ${fixture.name}`, async t => {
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
  const motion = Buffer.from(await readFuseFile(fs, "/moves.trf")).toString();
  if (fixture.name.includes("/contrast/")) {
    assert.equal(motion, fixture.motion);
  } else {
    // Field sizes/counts vary between libvidstab builds; every detected vector
    // must still match the recorded translation for its frame.
    const frames = motion.split("\n").filter(line => line.startsWith("Frame "));
    assert.equal(frames.length, 6);
    assert.equal(frames[0], "Frame 1 (List 0 [])");
    for (const [index, frame] of frames.entries()) {
      if (index === 0) continue;
      const vectors = frame.split("(LM ").slice(1);
      assert.ok(vectors.length > 0);
      for (const vector of vectors) assert.deepEqual(vector.split(" ").slice(0, 2), [index < 3 ? "-2" : "2", "0"]);
    }
  }
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});
