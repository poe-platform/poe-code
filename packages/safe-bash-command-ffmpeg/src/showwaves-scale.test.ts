import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 pixels and framecrc packets, including the partial final frame.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/showwaves-scale.json.gz", import.meta.url))).toString()) as {
  limits: Record<string, number>;
  inputHex: string;
  examples: { name: string; args: string[]; hex: string }[];
};

for (const example of fixture.examples) {
  it(`matches signed nonlinear ${example.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex") });
    const stderr: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand({ limits: fixture.limits }), {
      args: example.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), "");
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(example.hex, "hex"));
  });
}
