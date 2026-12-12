import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { readFileSync } from "node:fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Native ALAC MOV with three packets, including an eight-frame tail.
const alacMov = readFileSync(new URL("./fixtures/mp4-ast/caf-alac-copy.mov", import.meta.url));

for (const sync of [false, true]) {
  it(`copies MOV ALAC to a lossless seekable CAF (${sync ? "sync" : "async"})`, async () => {
    const volume = Volume.fromJSON({ "/out.caf": "keep" });
    volume.writeFileSync("/in.mov", alacMov);
    const args = ["-v", "error", "-y", "-i", "/in.mov", "-c:a", "copy", "/out.caf"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined,
        path => volume.readFileSync(path) as Buffer,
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
    // FFmpeg n9.0.2-39-g7adfbe40dc-20261031 decoded this exact CAF to all
    // 8,200 stereo frames, PCM SHA256 50d5595b384041baf4e0d17bef38434d327019e750cd522c87b3cf80a6fc41bf.
    assert.equal(createHash("sha256").update(volume.readFileSync("/out.caf") as Buffer).digest("hex"),
      "053e9ecbaf74ca1cc1c12bea9c2d99b36a6c289c19b62aa5b59111a41ef2d60a");
  });
}
