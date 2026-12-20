import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from(
  "00112233445566771d2e3f50617283943a4b5c6d7e8fa0b15768798a9bacbdce748596a7b8c9daeb91a2b3c4d5e6f708" +
  "1f304152637485963c4d5e6f8091a2b3596a7b8c9daebfd0768798a9bacbdced93a4b5c6d7e8f90ab0c1d2e3f40516273e4f60718293a4b5" +
  "5b6c7d8e9fb0c1d278899aabbccddeef95a6b7c8d9eafb0cb2c3d4e5f6071829cfe0f10213243546",
  "hex"
);

for (const { name, labels, error } of [
  { name: "routes both split labels to separate files", labels: ["a", "b"], error: undefined },
  { name: "rejects a split label mapped twice", labels: ["a", "a"], error: "already used elsewhere" },
  { name: "rejects an unconnected split label", labels: ["a"], error: "output 1 (b) unconnected" }
]) {
  test(`bundled ffmpeg ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x6",
          "-framerate", "3", "-i", "/in", "-filter_complex", "[0:v]split=2[a][b]",
          ...labels.flatMap((label, index) => ["-map", `[${label}]`, "-fps_mode", "passthrough",
            "-pix_fmt", "gray", "-f", "rawvideo", index === 0 ? "/out" : "/out2"])],
        fs, cwd: "/", env: {}, stdin: toByteSource(""),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal
      });
      if (error) {
        assert.notEqual(result.exitCode, 0, stderr);
        assert.ok(stderr.includes(error), stderr);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out2")), input);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
