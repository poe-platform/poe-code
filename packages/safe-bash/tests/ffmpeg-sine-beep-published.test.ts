import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(source: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "lavfi", "-i", source, "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}

// The 375 Hz PCM is recorded from FFmpeg 5.1.4 (@ffmpeg/core 0.12.10).
// The 438 Hz digests are from FFmpeg 8.0.1's native asrc_sine.c oscillator,
// which retains fractional phase remainders instead of rounding every step.
// Full-output checks cover both 40 ms bursts and the plain tone between them.
test("bundled sine beep aliases match integer PCM across frame boundaries", async () => {
  for (const option of ["b=2", "beep_factor=2:samples_per_frame=37"]) {
    const pcm = await render(`sine=f=375:r=8000:d=0.05:${option}`);
    assert.equal(pcm.length, 800);
    assert.deepEqual(Array.from({ length: 10 }, (_, i) => pcm.readInt16LE(i * 2)),
      [0, 5739, 9841, 11198, 9575, 5673, 882, -3198, -5294, -4880]);
    assert.equal(createHash("sha256").update(pcm).digest("hex"),
      "ce8b1da6968402bc608c9150d7fdfdc85a07acf5af2ab89d0501f029d4fceff0");
  }
});

test("bundled sine preserves the 438 Hz beep phase across the second burst", async () => {
  for (const frameSize of [1024, 127]) {
    const pcm = await render(`sine=f=438:r=8000:d=1.05:b=2:samples_per_frame=${frameSize}`);
    assert.equal(pcm.length, 16800);
    assert.equal(createHash("sha256").update(pcm).digest("hex"),
      "00697340ea95cad037cf46fe4a6473e75c37eb7455537aa8ebd96005b0f1c1b6");
  }
});

test("bundled sine retains exact plain PCM with either disabled beep alias", async () => {
  for (const option of ["", ":b=0", ":beep_factor=0"]) {
    const pcm = await render(`sine=f=438:r=8000:d=1.05${option}`);
    assert.equal(pcm.length, 16800);
    assert.equal(createHash("sha256").update(pcm).digest("hex"),
      "f051cfb65539bfa8cea179e015a37698898803f3a4d46bb204156a779e26d7c2");
  }
});
