import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-aap-precision.json" with { type: "json" };

test("bundled ffmpeg selects double aap state independently of float32 output", async () => {
  const expected = Buffer.from(fixture.expectedHex, "hex");
  const outputs: Buffer[] = [];
  for (const precision of ["", ":precision=double"]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", Buffer.alloc(fixture.frames * 4, Buffer.from(fixture.inputPeriodHex, "hex")));
      await writeFuseFile(fs, "/in1", Buffer.alloc(fixture.frames * 4, Buffer.from(fixture.desiredPeriodHex, "hex")));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in1",
          "-filter_complex", `[0:a][1:a]aap=order=4${precision},ashowinfo[out]`,
          "-map", "[out]", "-f", "f32le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      // Inspect the filter's planar sample format before the encoder packs f32le.
      const frames = stderr.split("\n").filter(line => line.includes("Parsed_ashowinfo_") && line.includes("fmt:"));
      assert.ok(frames.length > 0, stderr);
      assert.ok(frames.every(line => line.includes(precision ? "fmt:dblp " : "fmt:fltp ")), stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, fixture.frames * 2 * 4);
      assert.equal(output.length, expected.length);
      // Native default/double differ by <2e-11; allow scalar/SIMD reduction noise.
      for (let offset = 0; offset < expected.length; offset += 4) {
        assert.ok(Math.abs(output.readFloatLE(offset) - expected.readFloatLE(offset)) <= 2e-7,
          `${precision || "default"} sample ${offset / 4}`);
      }
      outputs.push(output);
    } finally {
      await fs.destroy();
    }
  }
  assert.notDeepEqual(outputs[0], outputs[1], "double processing must survive float32 output packing");
});
