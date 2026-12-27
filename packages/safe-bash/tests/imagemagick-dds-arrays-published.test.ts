import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/dds-arrays.json" with { type: "json" };

test("bundled magick redirects every DDS array element and cube face", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    for (const name of ["array-rgba-m3", "cube-array-bc1-m3"]) {
      const fixture = fixtures.find(fixture => fixture.name === name);
      assert.ok(fixture);
      const input = Buffer.from(fixture.input, "base64");
      await writeFuseFile(fs, "/in.dds", input);
      for (const allMips of [false, true]) {
        const result = await shell.exec(`magick ${allMips ? "-define dds:skip-mipmaps=false " : ""}in.dds -depth 8 rgba:- > out.rgba`);
        assert.partialDeepStrictEqual(result, { exitCode: 0, stdout: "", stderr: "" });
        const expected = fixture.frames.filter(frame => allMips || frame.level === 0)
          .map(frame => frame.rgba.repeat(frame.width * frame.height)).join("");
        assert.equal(Buffer.from(await readFuseFile(fs, "/out.rgba")).toString("hex"), expected);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.dds")), input);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
