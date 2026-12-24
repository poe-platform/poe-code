import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import { Shell } from "../src/shell/index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference: a single background kernel cell
// matches 65535 - source. Output is RGBA16 MSB, with no neighborhood edges.
for (const [method, rgb, alpha] of [
  ["HitAndMiss", "d7d7afaf8787", "bfbf"],
  ["Thinning", "000000000000", "0000"],
  ["Thicken", "ffffffffffff", "ffff"],
] as const) {
  for (const selection of ["default", "RGB", "A", "inactive", "absent"] as const) {
    test(`bundled magick ${method} honors ${selection} alpha selection`, async () => {
      const absent = selection === "absent";
      const input = Buffer.concat([
        Buffer.from(`P7\nWIDTH 1\nHEIGHT 1\nDEPTH ${absent ? 3 : 4}\nMAXVAL 255\nTUPLTYPE ${absent ? "RGB" : "RGB_ALPHA"}\nENDHDR\n`),
        Buffer.from(absent ? [40, 80, 120] : [40, 80, 120, 64]),
      ]);
      const fs = createMemoryFuseFileSystem();
      const stderr: Uint8Array[] = [];
      try {
        await writeFuseFile(fs, "/in.pam", input);
        const result = await createMagickCommand().execute({
          command: "magick",
          args: ["/in.pam",
            ...(selection === "RGB" || selection === "A" ? ["-channel", selection] : []),
            ...(selection === "inactive" ? ["-alpha", "deactivate"] : []),
            "-morphology", method, "1x1:0",
            ...(selection === "inactive" ? ["-alpha", "activate"] : []),
            "-depth", "16", "-endian", "MSB", "rgba:/out.raw"],
          fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail("Unexpected stdout"); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).toString(), "");
        const expectedRgb = selection === "A" ? "282850507878" : rgb;
        const expectedAlpha = absent ? "ffff" : selection === "RGB" || selection === "inactive" ? "4040" : alpha;
        assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expectedRgb + expectedAlpha);
      } finally { await fs.destroy(); }
    });
  }
}

test("shell convert includes active alpha in default hit-and-miss morphology", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pam", Buffer.concat([
      Buffer.from("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
      Buffer.from([40, 80, 120, 64]),
    ]));
    const result = await shell.exec("convert /in.pam -morphology HitAndMiss '1x1:0' -depth 16 -endian MSB rgba:-");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), "d7d7afaf8787bfbf");
  } finally { await shell.dispose(); await fs.destroy(); }
});
