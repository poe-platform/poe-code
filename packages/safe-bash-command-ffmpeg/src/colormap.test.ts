import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const recordings = [
  ...JSON.parse(readFileSync(new URL("./fixtures/colormap-kernel.json", import.meta.url), "utf8")),
  ...JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/colormap-patches.json.gz", import.meta.url))).toString())
] as {
  case: { name: string; args: string[]; files: Record<string, string>; limits: Record<string, number> };
  expectedHex: string;
}[];

for (const { case: fixture, expectedHex } of recordings) {
  it(`matches FFmpeg 7.0.2 ${fixture.name}`, async () => {
    const volume = Volume.fromJSON(Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")])));
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: fixture.limits }), {
      args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expectedHex);
  });
}
