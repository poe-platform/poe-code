import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Three 4x2 frames in G, B, R[, A] plane order. Inversion changes only R.
const fixtures = [
  { format: "gbrp",
    input: "25a423a221a01f9e9e1d9c1b9a19981717961594139211901d9c1b9a19981796961594139211900f0f8e0d8c0b8a09881594139211900f8e8e0d8c0b8a0988070786058403820180",
    inverted: "25a423a221a01f9e9e1d9c1b9a199817e869ea6bec6dee6f1d9c1b9a19981796961594139211900ff071f273f475f6771594139211900f8e8e0d8c0b8a098807f879fa7bfc7dfe7f" },
  { format: "gbrap",
    input: "25a423a221a01f9e9e1d9c1b9a1998171796159413921190900f8e0d8c0b8a091d9c1b9a19981796961594139211900f0f8e0d8c0b8a098888078605840382011594139211900f8e8e0d8c0b8a098807078605840382018080ff7efd7cfb7af9",
    inverted: "25a423a221a01f9e9e1d9c1b9a199817e869ea6bec6dee6f900f8e0d8c0b8a091d9c1b9a19981796961594139211900ff071f273f475f67788078605840382011594139211900f8e8e0d8c0b8a098807f879fa7bfc7dfe7f80ff7efd7cfb7af9" }
];

for (const { format, input, inverted } of fixtures) {
  for (const pipe of [false, true]) {
    for (const [filter, expected] of [["colorlevels", input], ["colorlevels=romin=1:romax=0", inverted]]) {
      it(`${format} ${filter} preserves all three frames from ${pipe ? "13-byte stdin" : "file"}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const bytes = Buffer.from(input, "hex");
        const errors: Uint8Array[] = [];
        try {
          if (!pipe) await writeFuseFile(fs, "/in.raw", bytes);
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", "4x2", "-framerate", "4", "-i", pipe ? "pipe:0" : "/in.raw",
              "-vf", filter!, "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
            stdin: pipe ? (async function* () {
              for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            })() : toByteSource(""),
            stdout: { async write() {} },
            stderr: { async write(chunk) { errors.push(chunk.slice()); } }
          });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          assert.equal(Buffer.concat(errors).toString(), "");
          assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected);
          assert.equal(bytes.toString("hex"), input);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
