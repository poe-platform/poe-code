import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: 513 stereo PCM16 frames at 8 kHz, plus the
// 160-frame FIR tail. Zero phase shifts PTS by -80 without changing PCM.
const recording: { inputHex: string; selectedHex: string; unselectedHex: string } = JSON.parse(
  gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-firequalizer-timestamps.json.gz", import.meta.url))).toString()
);

for (const zeroPhase of [false, true]) {
  for (const select of [false, true]) {
    test(`bundled firequalizer preserves PCM and packet PTS (zero_phase=${Number(zeroPhase)}, select=${select})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
      const filter = `firequalizer=gain=-3${zeroPhase ? ":zero_phase=1" : ""}${select ? ",aselect='gte(pts,0)'" : ""},ashowinfo`;
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2",
          "-i", "/in", "-af", filter, "-f", "s16le", "/out"],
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
      const selected = zeroPhase && select;
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, selected ? 644 : 2692);
      assert.deepEqual(output, Buffer.from(selected ? recording.selectedHex : recording.unselectedHex, "hex"));
      const frames = stderr.split("\n").filter(line => line.includes("Parsed_ashowinfo"));
      const expected = selected ? [[432, 1], [433, 160]]
        : zeroPhase ? [[-80, 512], [432, 1], [433, 160]] : [[0, 512], [512, 1], [513, 160]];
      assert.equal(frames.length, expected.length, stderr);
      for (const [index, [pts, count]] of expected.entries()) {
        assert.ok(frames[index]!.includes(`n:${index} pts:${pts} `), stderr);
        assert.ok(frames[index]!.includes(`fmt:fltp channels:2 chlayout:stereo rate:8000 nb_samples:${count} `), stderr);
      }
      assert.ok(peak > 0);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}
