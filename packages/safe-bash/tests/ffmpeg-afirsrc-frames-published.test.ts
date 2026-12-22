import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 mono PCM16. Both packet-size names select the
// leading 13 coefficients; the default packet contains all 65 taps.
const controlHex = "0200020003000400060008000b00100014001b00200029002f003c004600590062007500750091009900d100d7001301e2002701ee00090241028c05f804881834348818f8048c0541020902ee002701e2001301d700d10099009100750075006200590046003c002f00290020001b00140010000b00080006000400030002000200";

for (const option of ["n=13", "nb_samples=13", ""]) {
  test(`bundled afirsrc emits one coefficient packet for ${option || "default packet size"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i",
        "afirsrc=sample_rate=8000:taps=65:frequency=0 0.3 1:magnitude=1 0.5 0:phase=0 0 0" + (option ? `:${option}` : ""),
        "-frames:a", "1", "-f", "s16le", "/out"],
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
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, option ? 26 : 130);
    assert.deepEqual(output, Buffer.from(controlHex, "hex").subarray(0, option ? 26 : 130));
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
