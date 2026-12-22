import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 bytes and repeat+debug permission transitions.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/perms-random.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, [string]> };
  reference: { hex: string }; transitions: string[];
}[];
for (const recording of recordings) {
  it(`matches recorded permissions and bytes: ${recording.case.name}`, async () => {
    const volume = Volume.fromJSON(Object.fromEntries(Object.entries(recording.case.files)
      .map(([path, [hex]]) => [`/${path}`, Buffer.from(hex, "hex")])));
    const errors: Uint8Array[] = [];
    const args = [...recording.case.args];
    args[1] = "repeat+debug";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    const stderr = Buffer.concat(errors).toString();
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), recording.reference.hex);
    assert.deepEqual(stderr.split("\n").filter(line => line.startsWith("[perms] "))
      .map(line => line.slice(8)), recording.transitions);
    for (const [path, [hex]] of Object.entries(recording.case.files)) {
      assert.equal((volume.readFileSync(`/${path}`) as Buffer).toString("hex"), hex);
    }
  });
}
