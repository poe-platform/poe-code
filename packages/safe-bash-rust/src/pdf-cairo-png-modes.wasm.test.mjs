import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { PDFDocument, rgb } from "pdf-lib";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

test("Cairo WASM preserves grayscale samples and packed mono rows", async () => {
  const document = await PDFDocument.create();
  const page = document.addPage([9, 2]);
  page.drawRectangle({x: 0, y: 0, width: 4, height: 2, color: rgb(1, 0, 0)});
  page.drawRectangle({x: 4, y: 0, width: 4, height: 2, color: rgb(0, 1, 0)});
  const shell = new RustWasmBash({cwd: "/", forceNative: true, files: {
    "/input.pdf": await document.save({useObjectStreams: false}),
  }});
  try {
    for (const [mode, depth, row] of [
      ["gray", 8, [0, 76, 76, 76, 76, 150, 150, 150, 150, 255]],
      ["mono", 1, [0, 15, 128]],
    ]) {
      const result = await shell.exec(`pdftocairo -png -${mode} -singlefile -r 72 /input.pdf /page`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(shell._companion, null);
      const png = Buffer.from(await readFuseFile(shell.fs, "/page.png"));
      assert.deepEqual([...png.subarray(24, 26)], [depth, 0]);
      const chunks = [];
      for (let at = 8; at < png.length;) {
        const length = png.readUInt32BE(at);
        if (png.toString("ascii", at + 4, at + 8) === "IDAT") chunks.push(png.subarray(at + 8, at + 8 + length));
        at += length + 12;
      }
      assert.deepEqual([...inflateSync(Buffer.concat(chunks))], [...row, ...row]);
    }
  } finally {
    await shell.dispose();
  }
});
