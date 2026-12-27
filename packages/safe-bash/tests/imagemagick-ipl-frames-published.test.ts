import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Bio-Formats 8.1.1-checked IPL: big-endian unsigned 16-bit grayscale,
// 3x2 pixels, Z=1/T=2. Both frames must retain all three equal RGB channels.
const input = Buffer.from("bW1tbQAAAAQAABAPZGF0YQAAADQAAAADAAAAAgAAAAEAAAABAAAAAgAAAAIAAAA2AFsAWAB9//8AAACbAMAAvQDi//9maW5pAAAAAA==", "base64");
const expected = Buffer.from("AAAAAAAA//8ANgA2ADb//wBbAFsAW///AFgAWABY//8AfQB9AH3/////////////AAAAAAAA//8AmwCbAJv//wDAAMAAwP//AL0AvQC9//8A4gDiAOL/////////////", "base64");

for (const mode of ["file", "redirection", "sdk"] as const) {
  test(`bundled ImageMagick preserves IPL grayscale frames through ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.ipl", input);
      const result = await shell.exec(
        `magick ipl:${mode === "file" ? "in.ipl" : "-"} -depth 16 -endian MSB rgba:out.rgba${mode === "redirection" ? " < in.ipl" : ""}`,
        { signal: AbortSignal.timeout(8000), ...(mode === "sdk" ? { stdin: input } : {}) },
      );
      assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgba")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.ipl")), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
