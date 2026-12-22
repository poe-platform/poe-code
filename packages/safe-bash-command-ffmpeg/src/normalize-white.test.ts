import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, independently checked against per-channel endpoint stretching.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/normalize-white.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string;
}[];

async function run(fixture: typeof cases[number]) {
  const files = Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  const args = [...fixture.case.args];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const fixture of cases) it(`matches recorded ${fixture.case.name}`, async () => {
  const output = await run(fixture);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.expectedHex);
});
