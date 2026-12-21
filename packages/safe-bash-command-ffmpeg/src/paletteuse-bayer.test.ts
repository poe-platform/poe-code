import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, independently checked using lightness, alpha and Bayer offsets.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/paletteuse-bayer.json.gz", import.meta.url))).toString()) as {
  case: { name: string; size: number[]; operation: string; args: string[]; files: Record<string, string> };
  model: { expected: string };
}[];

for (const fixture of cases) {
  it(`paletteuse matches all recorded RGBA frames: ${fixture.case.name}`, async () => {
    const volume = Volume.fromJSON(Object.fromEntries(Object.entries(fixture.case.files)
      .map(([path, hex]) => [path, Buffer.from(hex, "hex")])));
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.model.expected, "hex"));
  });
}

it("recordings distinguish Bayer scales and preserve full-frame mapping in rectangle mode", () => {
  for (let index = 0; index < cases.length; index += 3) {
    assert.notEqual(cases[index]!.model.expected, cases[index + 1]!.model.expected);
    assert.equal(cases[index]!.model.expected, cases[index + 2]!.model.expected);
  }
});
