import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 PCM16 first packet, 8000 Hz mono, seed 42.
const prefix = Buffer.from("67841cda80a2ea83f0eb5d71c37a8226762b473a4dcae690c789", "hex");

for (const option of ["n=13", "nb_samples=13", "n=1024"]) {
  test(`bundled anoisesrc honors one requested packet with ${option}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    for (const frames of [[], ["-frames:a", "1"]]) {
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i",
          `anoisesrc=d=0.032:r=8000:${option}:seed=42`, ...frames, "-f", "s16le", frames.length ? "/packet" : "/full"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(reserved, 0);
    }
    const packet = Buffer.from(await readFuseFile(fs, "/packet"));
    const full = Buffer.from(await readFuseFile(fs, "/full"));
    assert.equal(full.length, 512);
    assert.equal(packet.length, option === "n=1024" ? 512 : 26);
    assert.deepEqual(packet.subarray(0, 26), prefix);
    assert.deepEqual(packet, full.subarray(0, packet.length));
    assert.ok(checks > 1);
    assert.ok(peak > 0);
  });
}
