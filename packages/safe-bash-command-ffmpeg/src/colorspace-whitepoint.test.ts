import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2, single graph thread; two independent recordings matched exactly.
const recordings = JSON.parse(readFileSync(new URL("./fixtures/colorspace-whitepoint.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; inputHex: string; expectedHex: string;
}[];

for (const recording of recordings) {
  it(`matches recorded ${recording.name}`, async () => {
    const volume = Volume.fromJSON({ "/0": Buffer.from(recording.inputHex, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: recording.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(recording.expectedHex, "hex"));
    assert.equal(volume.readFileSync("/0").toString("hex"), recording.inputHex);
  });
}
