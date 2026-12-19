import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import reference from "./fixtures/imagemagick/pdb-input.json" with { type: "json" };

const input = Buffer.from(reference.input, "base64");

test("published ImageMagick identifies and converts PDB filenames and explicit coders", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.pdb", input);
    for (const source of ["input.pdb", "pdb:input.pdb", "PDB:input.pdb"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stdout, "PDB 64 64;");
      const converted = await shell.exec(`magick ${source} -depth 8 out.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      const image = decodeImage(await readFuseFile(fs, "/out.png"));
      assert.equal(image.width, reference.width);
      assert.equal(image.height, reference.height);
      assert.equal(createHash("sha256").update(image.data).digest("hex"), reference.sha256);
      for (const { index, rgba } of reference.pixels) assert.deepEqual([...image.data.subarray(index * 4, index * 4 + 4)], rgba);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("published ImageMagick decodes an in-memory PDB file to the recorded RGBA stdout", async () => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/input.pdb", input);
    const result = await createMagickCommand().execute({ command: "magick", args: ["pdb:input.pdb", "-depth", "8", "rgba:-"],
      fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(result.exitCode, 0);
    assert.equal(createHash("sha256").update(Buffer.concat(stdout)).digest("hex"), reference.sha256);
  } finally { await fs.destroy(); }
});

test("PDB decode errors and exhausted image storage preserve the destination", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const original = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/out.png", original);
    await writeFuseFile(fs, "/input.pdb", input.subarray(0, 44));
    const truncated = await shell.exec("magick pdb:input.pdb -depth 8 out.png");
    assert.notEqual(truncated.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.png"), original);
    await writeFuseFile(fs, "/input.pdb", input);
    const limited = await shell.exec("magick -limit memory 0 -limit disk 0 pdb:input.pdb -depth 8 out.png");
    assert.notEqual(limited.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.png"), original);
  } finally { await shell.dispose(); await fs.destroy(); }
});
