import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/portable.js";
import { fixture } from "../commands/helpers.js";

for (const maxMemoryBytes of [512, 2048]) {
  test(`bundled ffmpeg admits scale working storage with a ${maxMemoryBytes}-byte budget`, async () => {
    const pixel = new Uint8Array([12, 34, 56, 255]);
    const fs = await fixture({ "input.rgba": Buffer.alloc(16, pixel), "output.rgba": "KEEP" });
    const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands({ limits: { maxMemoryBytes } }));
    try {
      const input = "ffmpeg -y -v error -f rawvideo -pix_fmt rgba -s 2x2 -i input.rgba";
      const control = await shell.exec(`${input} -vf null -pix_fmt rgba -f rawvideo control.rgba`);
      assert.equal(control.exitCode, 0, control.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/control.rgba")), Buffer.alloc(16, pixel));
      const result = await shell.exec(`${input} -vf scale=4:4:flags=bilinear -pix_fmt rgba -f rawvideo output.rgba`);
      const output = Buffer.from(await readFuseFile(fs, "/work/output.rgba"));
      if (maxMemoryBytes === 512) {
        assert.notEqual(result.exitCode, 0);
        assert.ok(result.stderr.includes("maxMemoryBytes"), result.stderr);
        assert.equal(output.toString(), "KEEP");
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(output, Buffer.alloc(64, pixel));
      }
    } finally { await shell.dispose(); }
  });
}
