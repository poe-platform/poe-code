import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "./fixtures/imagemagick/resize-window-support.json" with { type: "json" };

const input = Buffer.concat([
  Buffer.from("P7\nWIDTH 6\nHEIGHT 4\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
  Buffer.from(Array.from({ length: 24 }, (_, i) => {
    const x = i % 6, y = Math.floor(i / 6);
    return [(47 * x + 19 * y) % 256, (13 * x + 71 * y) % 256, (97 * x + 29 * y) % 256, [255, 128, 0, 64][(x + y) % 4]!];
  }).flat())
]);

// Exact RGBA bytes agreed by ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI.
for (const { geometry, support, rgba } of fixtures) {
  test(`bundled Hann/Sinc resize to ${geometry} honors window support ${support ?? "default"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.pam", input);
      const define = support === null ? "" : `-define filter:win-support=${support}`;
      const result = await shell.exec(`magick /in.pam -filter Sinc -define filter:window=Hann ${define} -resize '${geometry}' -depth 8 -write rgba:/out -format '%wx%h:%[colorspace];' info:`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${geometry.slice(0, -1)}:sRGB;`);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), rgba);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("bundled ImageMagick SDK sets and clears independent window support", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in.pam", input);
    const result = await createMagickCommand().execute({
      command: "magick", fs, cwd: "/", env: {}, stdin: toByteSource(""),
      args: ["/in.pam", "-filter", "Sinc", "-define", "filter:window=Hann",
        "-set", "option:filter:win-support", "1.5", "-resize", "3x2!", "-depth", "8", "-write", "rgba:/changed",
        "+delete", "+set", "option:filter:win-support", "/in.pam", "-resize", "3x2!", "-depth", "8", "rgba:/out"],
      signal: AbortSignal.timeout(10000), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/changed")).toString("hex"), fixtures.find(row => row.geometry === "3x2!" && row.support === 1.5)!.rgba);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), fixtures.find(row => row.geometry === "3x2!" && row.support === null)!.rgba);
  } finally {
    await fs.destroy();
  }
});
