import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// Independent explicit PICON decode: @imagemagick/magick-wasm 0.0.47,
// ImageMagick 7.1.2-37 Q8. The fixture is XPM with the PICON palette.
const input = readFileSync(new URL("./fixtures/imagemagick-input.picon", import.meta.url));
const rgbaSha256 = "c4930e2c4c1e5754d70d2a539ca69b6a8fbc5bcd6ed0dce4c89f3b4e30d20013";

test("bundled ImageMagick reads PICON files and stdin without stripping literal colons", async () => {
  const fs = createMemoryFuseFileSystem(), command = createMagickCommand();
  async function run(args: string[]) {
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "magick", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  }
  try {
    for (const path of ["input.picon", "input.bin", "photo:input.picon"]) await writeFuseFile(fs, `/${path}`, input);
    for (const path of ["input.picon", "picon:input.picon", "PICON:input.bin[0]", "photo:input.picon", "picon:-"]) {
      for (const ping of [[], ["-ping"]]) {
        const result = await run(["identify", ...ping, "-format", "%m %w %h;", path]);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "PICON 48 48;");
      }
      const result = await run([path, "-depth", "8", "out.png"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const image = decodeImage(await readFuseFile(fs, "/out.png"));
      assert.deepEqual([image.width, image.height], [48, 48]);
      assert.equal(createHash("sha256").update(image.data).digest("hex"), rgbaSha256);
    }
    for (const path of ["input.picon", "input.bin", "photo:input.picon"]) {
      assert.deepEqual(await readFuseFile(fs, `/${path}`), new Uint8Array(input));
    }
  } finally { await fs.destroy(); }
});
