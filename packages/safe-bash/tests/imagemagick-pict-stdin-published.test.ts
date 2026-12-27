import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled PICT and PCT preserve pixels through redirection and binary pipelines", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  // Recorded Netpbm 8x1 solid RGB(17,33,133), preceded by its 512-byte file header.
  const input = Buffer.concat([Buffer.alloc(512), Buffer.from(
    "AIwAAAAAAAEACAARAv8MAP////8AAAAAAAAAAAAIAAAAAQAAAAAAAAABAAoAAAAAAAEACACYgAgAAAAAAAEACAAAAAAAAAAAAEgAAABIAAAAAAAIAAEACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARESEhhYUAAAAAAAEACAAAAAAAAQAIAAAC+QAAAP8=",
    "base64",
  )]);
  try {
    for (const prefix of [0, 0x1234]) {
      input.writeUInt16BE(prefix);
      await writeFuseFile(fs, "/in.pict", input);
      for (const format of ["pict", "pct"]) {
        for (const script of [
          `magick ${format}:/in.pict -depth 8 rgba:/out.raw`,
          `magick ${format}:- -depth 8 rgba:/out.raw < /in.pict`,
          `magick /in.pict ${format}:- | magick ${format}:- -depth 8 rgba:/out.raw`,
        ]) {
          const result = await shell.exec(script, { signal: AbortSignal.timeout(10000) });
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), "112185ff".repeat(8));
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pict")), input);
        }
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
