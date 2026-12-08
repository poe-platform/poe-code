import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const fixture = readFileSync(new URL("../../mp4-ast/src/fixtures/vp9-stereo.webm", import.meta.url));

for (const sync of [false, true]) {
  it(`${sync ? "sync" : "async"} WebM copy preserves stereoscopic layout`, async () => {
    const volume = Volume.fromJSON({ "/in.webm": fixture });
    const args = ["-y", "-v", "error", "-i", "/in.webm", ...(sync ? [] : ["-map", "0"]), "-c", "copy", "/out.webm"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined,
        path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const copied = parseMkv(new Uint8Array(volume.readFileSync("/out.webm") as Buffer));
    const source = parseMkv(new Uint8Array(fixture));
    // Matroska StereoMode = 1 (side by side, left eye first).
    const stereo = Buffer.from([0x53, 0xb8, 0x81, 1]);
    assert.ok(fixture.includes(stereo));
    assert.ok((volume.readFileSync("/out.webm") as Buffer).includes(stereo),
      "stream copy retains the native StereoMode element");
    assert.deepEqual(copied.tracks[0]!.samples.map(sample => sample.data),
      source.tracks[0]!.samples.map(sample => sample.data));
  });
}
