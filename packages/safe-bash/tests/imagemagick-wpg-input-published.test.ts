import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import reference from "../../image-ast/src/fixtures/wpg.json" with { type: "json" };

const input = Buffer.from(reference.input, "base64");

test("bundled WPG filename, explicit coder and buffered stdin match the independent decode", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.wpg", input);
    for (const source of ["input.wpg", "wpg:input.wpg"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stdout, "WPG 64 64;");
      const converted = await shell.exec(`magick ${source} -depth 8 out.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      const image = decodeImage(await readFuseFile(fs, "/out.png"));
      assert.equal(image.width, 64); assert.equal(image.height, 64);
      assert.equal(createHash("sha256").update(image.data).digest("hex"), reference.sha256);
    }
    const stdout: Uint8Array[] = [];
    const result = await createMagickCommand().execute({ command: "magick", args: ["wpg:-", "-depth", "8", "rgba:-"],
      fs, cwd: "/", env: {}, stdin: toByteSource(input), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(result.exitCode, 0);
    assert.equal(createHash("sha256").update(Buffer.concat(stdout)).digest("hex"), reference.sha256);
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled Image AST dependency decodes WPG pixels", () => {
  const image = decodeImage(input);
  assert.equal(image.format, "wpg");
  assert.equal(createHash("sha256").update(image.data).digest("hex"), reference.sha256);
});
