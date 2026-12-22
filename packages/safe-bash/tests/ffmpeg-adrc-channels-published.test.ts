import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-adrc-channels.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: nonzero 8 kHz stereo f64le, p+6 with a 1 ms attack.
for (const fixture of fixtures) {
  test(`bundled adrc selects FL and FR for ${fixture.frames} stereo frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.input, "base64"));
    const outputs = new Map<string, Buffer>();
    for (const selection of ["unity", "all", "FL", "FR"]) {
      let stderr = "";
      let reserved = 0;
      let peak = 0;
      const filter = selection === "unity" ? "adrc=transfer=p" :
        `adrc=transfer=p+6:attack=1:channels=${selection}`;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-af", filter, "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const actual = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(actual.length, fixture.frames * 4);
      outputs.set(selection, actual);
      const recorded = fixture.outputs.find(output => output.selection === selection);
      if (recorded) {
        const expected = Buffer.from(recorded.pcm, "base64");
        assert.equal(actual.length, expected.length);
        for (let i = 0; i < actual.length; i += 2) {
          assert.ok(Math.abs(actual.readInt16LE(i) - expected.readInt16LE(i)) <= 1,
            `${selection}: sample ${i / 2}`);
        }
      }
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    }
    for (const [selected, name] of ["FL", "FR"].entries()) {
      const actual = outputs.get(name)!;
      for (let frame = 0; frame < fixture.frames; frame++) {
        for (let channel = 0; channel < 2; channel++) {
          const offset = frame * 4 + channel * 2;
          const expected = outputs.get(channel === selected ? "all" : "unity")!;
          assert.equal(actual.readInt16LE(offset), expected.readInt16LE(offset),
            `${name}: frame ${frame}, channel ${channel}`);
        }
      }
    }
  });
}
