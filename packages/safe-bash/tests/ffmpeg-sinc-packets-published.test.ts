import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 PCM16 for the default 64-sample padded packet.
const packetHex = "00000000fefffcff0a002400000071ff62ff0b01bb02000058f987f9ea0add253333dd25ea0a87f958f90000bb020b0162ff71ff000024000a00fcfffeff000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
for (const packetOption of [":n=13", ":nb_samples=13", ""]) {
  test(`bundled sinc preserves exact first-packet bytes with ${packetOption || "default packet size"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i",
        `sinc=lp=1600:lptaps=33:sample_rate=8000${packetOption}`, "-frames:a", "1", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
      Buffer.from(packetOption ? packetHex.slice(0, 52) : packetHex, "hex"));
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
