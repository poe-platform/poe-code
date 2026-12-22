import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 PCM16: 768 and 256 samples, with 512-sample input packets.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ainterleave-duration.json.gz", import.meta.url))).toString()) as {
  name: string; inputHex: string; files: Record<string, string>; args: string[]; hex: string;
}[];

for (const fixture of cases) {
  it(`matches FFmpeg ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({});
    for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
      volume.writeFileSync(path, Buffer.from(hex, "hex"));
    }
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.hex, "hex"));
  });
}

it("rejects shortest output above the byte limit without replacing the destination", async () => {
  const fixture = cases.find(fixture => fixture.name === "duration")!;
  const volume = Volume.fromJSON({ "/out": "keep" });
  for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
    volume.writeFileSync(path, Buffer.from(hex, "hex"));
  }
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 1535 } }), {
    args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
