import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import recordings from "./fixtures/bm3d-final.json" with { type: "json" };

// Two single-thread FFmpeg 7.0.2 captures agreed for each two-frame YUV444P case.
for (const { width, height, args, input, reference, expected, basic } of recordings) {
  for (const mode of ["basic", "final"] as const) {
    it(`matches ${mode} BM3D with a reference on both ${width}x${height} frames and all planes`, async () => {
      const source = inflateSync(Buffer.from(input, "base64"));
      const guide = inflateSync(Buffer.from(reference, "base64"));
      const recorded = inflateSync(Buffer.from(mode === "final" ? expected : basic, "base64"));
      const volume = Volume.fromJSON({ "/in": source, "/in2": guide });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: args.map(arg => arg.replace("estim=final", `estim=${mode}`)), cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      const size = width * height;
      assert.equal(output.length, size * 3 * 2);
      for (let frame = 0; frame < 2; frame++) for (let plane = 0; plane < 3; plane++) {
        const offset = (frame * 3 + plane) * size;
        const actual = output.subarray(offset, offset + size);
        const wanted = recorded.subarray(offset, offset + size);
        assert.ok(actual.equals(wanted), `frame ${frame}, plane ${plane}: ${actual.filter((v, i) => v !== wanted[i]).length} differences`);
      }
      assert.deepEqual(volume.readFileSync("/in"), source);
      assert.deepEqual(volume.readFileSync("/in2"), guide);
    });
  }
}
