import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: both tripod settings recorded twice with identical output bytes.
const fixture: {
  inputHex: string;
  files: Record<string, string>;
  cases: { tripod: number; args: string[]; outputHex: string }[];
} = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vidstabtransform-tripod.json.gz", import.meta.url))).toString());

const tripod = fixture.cases.find(recording => recording.tripod === 1)!;
const control = {
  name: "absolute unsmoothed control matches tripod output",
  args: tripod.args.map(arg => arg.startsWith("vidstabtransform=")
    ? arg.split(":").map(option => option === "tripod=1" ? "tripod=0"
      : option === "smoothing=2" ? "smoothing=0"
      : option === "relative=1" ? "relative=0" : option).join(":") : arg),
  outputHex: tripod.outputHex
};

for (const recording of [
  ...fixture.cases.map(recording => ({ ...recording, name: `tripod=${recording.tripod} matches recorded native bytes` })),
  control
]) {
  test(`bundled vidstabtransform ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    for (const [path, content] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(content));
    }
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(recording.outputHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    for (const [path, content] of Object.entries(fixture.files)) {
      assert.equal(Buffer.from(await readFuseFile(fs, path)).toString(), content);
    }
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}
