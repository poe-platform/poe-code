import assert from "node:assert/strict";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Three 8x6 gray frames at 3 fps; unmatched dispatch must preserve every byte.
const input = Buffer.from(
  "00112233445566771d2e3f50617283943a4b5c6d7e8fa0b15768798a9bacbdce748596a7b8c9daeb91a2b3c4d5e6f7081f304152637485963c4d5e6f8091a2b3596a7b8c9daebfd0768798a9bacbdced93a4b5c6d7e8f90ab0c1d2e3f40516273e4f60718293a4b55b6c7d8e9fb0c1d278899aabbccddeef95a6b7c8d9eafb0cb2c3d4e5f6071829cfe0f10213243546",
  "hex"
);

for (const schedule of ["0 nowhere unsupported 1", "0 custom@missing arbitrary value", "0 hflip enable 0"]) {
  it(`preserves frames for absent sendcmd target: ${schedule}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        fs, command: "ffmpeg",
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x6",
          "-framerate", "3", "-i", "/in", "-vf", `sendcmd=c='${schedule}'`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
