import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/jpeg-orientation.json" with { type: "json" };

// Fixed-point coefficients and rotations from FFmpeg 7.0.2 mjpegdec.c.
const matrices = [
  [-65536, 0, 0, 65536, -180], [-65536, 0, 0, -65536, -180], [65536, 0, 0, -65536, 0],
  [0, 65536, 65536, 0, -90], [0, 65536, -65536, 0, -90],
  [0, -65536, -65536, 0, 90], [0, -65536, 65536, 0, 90]
];

test("bundled ffprobe preserves JPEG frame display matrices and coded dimensions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    for (const endian of ["le", "be"]) for (let orientation = 1; orientation <= 8; orientation++) {
      const fixture = fixtures.cases.find(row => row.name === `${endian}/${orientation}/tags`)!;
      const bytes = Buffer.from(fixtures.jpegHex.slice(0, 4) + fixture.app1Hex + fixtures.jpegHex.slice(4), "hex");
      await writeFuseFile(fs, "/in.jpg", bytes);
      const result = await shell.exec("ffprobe -v error -show_entries frame=width,height:frame_side_data=side_data_type,displaymatrix,rotation -of json /in.jpg");
      assert.equal(result.exitCode, 0, result.stderr);
      const frame = JSON.parse(result.stdout).frames[0];
      assert.equal(frame.width, 4);
      assert.equal(frame.height, 2);
      const coefficients = matrices[orientation - 2];
      if (!coefficients) { assert.equal(frame.side_data_list, undefined); continue; }
      const [a, b, c, d, rotation] = coefficients;
      const matrix = [a, b, 0, c, d, 0, 0, 0, 1073741824];
      assert.deepEqual(frame.side_data_list, [{
        side_data_type: "3x3 displaymatrix", rotation,
        displaymatrix: "\n" + [0, 1, 2].map(row =>
          `${String(row).padStart(8, "0")}:  ${matrix.slice(row * 3, row * 3 + 3).map(value => String(value).padStart(11, " ")).join(" ")}\n`
        ).join("")
      }]);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
