import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

for (const format of ["yuv444p", "yuv420p"]) {
  for (const [layout, reversed] of [["format=frameseq", false], ["frameseq", true]] as const) {
    it(`framepack=${layout} preserves ${format} samples at twice the input rate`, async () => {
      const size = format === "yuv444p" ? 144 : 72;
      const views = [0, 1].map(view => Array.from({ length: 4 }, (_, frame) => {
        return Buffer.concat([0, 1, 2].map(plane => Buffer.from(
          Array.from({ length: format === "yuv444p" || plane === 0 ? 48 : 12 },
            (_, sample) => (3 + view * 103 + frame * 29 + plane * 67 + sample * 17) % 256))));
      }));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/left", Buffer.concat(views[0]!));
        await writeFuseFile(fs, "/right", Buffer.concat(views[1]!));
        let diagnostic = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs,
          args: ["-v", "error", "-y", ...["/left", "/right"].flatMap(path => [
            "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6", "-framerate", "4", "-i", path
          ]), "-filter_complex", `${reversed ? "[1:v][0:v]" : "[0:v][1:v]"}framepack=${layout}[v]`,
          "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "framehash", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
        const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
        assert.ok(output.includes("#tb 0: 1/8\n"), output);
        assert.ok(output.includes("#dimensions 0: 8x6\n"), output);
        // FFmpeg 7.0.2: L0,R0,L1,R1,..., each unchanged picture occupies one 1/8 s tick.
        const expected = views[0]!.flatMap((_, frame) =>
          (reversed ? [views[1]!, views[0]!] : views).map(view => view[frame]!));
        assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim())),
        expected.map((frame, index) => ["0", String(index), String(index), "1", String(size),
          createHash("sha256").update(frame).digest("hex")]));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/left")), Buffer.concat(views[0]!));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/right")), Buffer.concat(views[1]!));
      } finally { await fs.destroy(); }
    });
  }
}
