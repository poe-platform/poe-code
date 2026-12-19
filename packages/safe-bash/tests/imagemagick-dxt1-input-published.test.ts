import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// Recorded with native ImageMagick: magick -size 4x4 xc:red xc:blue +append -depth 8 in.dds
const fixture = Buffer.from("444453207c00000007100a000400000008000000100000000000000004000000494d4147454d414749434b0000000000000000000000000000000000000000000000000000000000000000002000000004000000445854310000000000000000000000000000000000000000081040000000000000000000000000000000000000f800f8000000001f001f000000000000f800f80000000004d804d8000000001bd80a50abaaaaaa", "hex");
const pixels = Buffer.from(("ff0000ff".repeat(4) + "0000ffff".repeat(4)).repeat(4), "hex");

test("bundled ImageMagick resolves DXT1 coders while preserving unrelated colon paths", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createMagickCommand();
  try {
    for (const path of ["/input.dxt1", "/input.bin", "/unregistered:input.dxt1"]) {
      await writeFuseFile(fs, path, fixture);
    }
    for (const input of ["input.dxt1", "dxt1:input.dxt1", "DXT1:input.bin", "unregistered:input.dxt1"]) {
      for (const identify of [true, false]) {
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await command.execute({
          command: "magick",
          args: identify ? ["identify", "-format", "%m %w %h;", input] : [input, "-depth", "8", "out.png"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, `${input}: ${Buffer.concat(stderr).toString()}`);
        assert.equal(Buffer.concat(stderr).toString(), "");
        if (identify) {
          assert.equal(Buffer.concat(stdout).toString(), "DXT1 8 4;");
        } else {
          const image = decodeImage(await readFuseFile(fs, "/out.png"));
          assert.equal(image.width, 8);
          assert.equal(image.height, 4);
          assert.deepEqual(Buffer.from(image.data), pixels);
        }
      }
    }
  } finally { await fs.destroy(); }
});
