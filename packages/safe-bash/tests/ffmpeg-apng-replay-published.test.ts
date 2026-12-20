import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Independent four-frame 8x6 APNG, three plays, quarter-second delay units.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAAAAADbboAnAAAACGFjVEwAAAAEAAAAA+XEN2oAAAAaZmNUTAAAAAAAAAAIAAAABgAAAAAAAAAAAAEABAAAFaOPHQAAAEFJREFUeJwBNgDJ/wAADRonNEFOWwAdKjdEUV5reAA6R1RhbnuIlQBXZHF+i5ilsgB0gY6bqLXCzwCRnqu4xdLf7LodFiH/qATSAAAAGmZjVEwAAAABAAAACAAAAAYAAAAAAAAAAAACAAQAAMlwHxkAAABFZmRBVAAAAAJ4nAE2AMn/ACUyP0xZZnOAAEJPXGl2g5CdAF9seYaToK26AHyJlqOwvcrXAJmms8DN2uf0ALbD0N3q9wQRcnwbEbUAzbEAAAAaZmNUTAAAAAMAAAAIAAAABgAAAAAAAAAAAAMABAAAGYblQAAAAEVmZEFUAAAABHicATYAyf8ASldkcX6LmKUAZ3SBjpuotcIAhJGeq7jF0t8Aoa67yNXi7/wAvsvY5fL/DBkA2+j1Ag8cKTYM2x0Bh7G+2gAAABpmY1RMAAAABQAAAAgAAAAGAAAAAAAAAAAAAQAEAACOjMRaAAAARWZkQVQAAAAGeJwBNgDJ/wBvfImWo7C9ygCMmaazwM3a5wCptsPQ3er3BADG0+Dt+gcUIQDj8P0KFyQxPgAADRonNEFOWzQrGfH+c40pAAAAAElFTkSuQmCC", "base64");

test("bundled ffmpeg honors APNG replay through a bounded first repeat", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    for (const [ignore, indices] of [
      [0, [0, 1, 1, 2, 2, 2, 3, 0, 1]],
      [1, [0, 1, 1, 2, 2, 2, 3]]
    ] as const) {
      const result = await shell.exec(`ffmpeg -v error -y -f apng -ignore_loop ${ignore} -i /in -vf fps=4:round=near -frames:v 9 -fps_mode passthrough -pix_fmt gray -bitexact -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      const expected = Uint8Array.from(indices.flatMap(frame => Array.from({ length: 48 }, (_, i) =>
        (13 * (i % 8) + 29 * Math.floor(i / 8) + 37 * frame) % 256)));
      assert.deepEqual(await readFuseFile(fs, "/out"), expected);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
