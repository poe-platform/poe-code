import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createPdftoppmCommand } from "./index.js";

it.each([
  [120.5, 689, 143.3, 20.8],
  [110.7, 375.4, 243.5, 24],
])("renders the filled form border at %s,%s in every thin-line mode", async (x, y, width, height) => {
  const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
  page.setRawContentStream(`0 G 1 .8 .6 rg .1 w ${x} ${y} ${width} ${height} re B*`);
  page.drawText("soup", { x: x + 4, y: y + 6, size: 12 });
  for (const scale of [1, 2]) {
    let defaultPixels: Uint8Array | undefined;
    for (const mode of [undefined, "none", "solid", "shape"] as const) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", doc.save());
      const cropX = Math.floor(x - 3) * scale, cropY = Math.floor(792 - y - height - 3) * scale;
      const argumentValues = createCommandArguments([
        "-png", "-r", String(72 * scale), "-singlefile", "-x", String(cropX), "-y", String(cropY),
        "-W", String(Math.ceil(width + 6) * scale), "-H", String(Math.ceil(height + 6) * scale),
        ...(mode ? ["-thinlinemode", mode] : []), "/in.pdf", "/out",
      ]);
      const result = await createPdftoppmCommand().execute({
        command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} },
      });
      expect(result.exitCode).toBe(0);
      const image = decodePng(await readFuseFile(fs, "/out.png"));
      if (!mode) defaultPixels = image.data;
      if (mode === "none") assert.deepEqual(image.data, defaultPixels);
      const red = (px: number, py: number) => image.data[((py - cropY) * image.width + px - cropX) * 4]!;
      for (const edge of [792 - y - height, 792 - y]) {
        const row = Math.round((edge - .05) * scale), along = Math.floor((x + width / 2) * scale);
        expect(Math.min(...[row - 1, row, row + 1].map(at => red(along, at)))).toBeLessThan(255);
        if (!mode || mode === "none") expect(red(along, row)).toBe(0);
      }
      for (const edge of [x, x + width]) {
        const col = Math.round((edge - .05) * scale), along = Math.floor((792 - y - height / 2) * scale);
        expect(Math.min(...[col - 1, col, col + 1].map(at => red(at, along)))).toBeLessThan(255);
        if (!mode || mode === "none") expect(red(col, along)).toBe(0);
      }
      // The interior includes both the colored fill and the text, unchanged by stroke mode.
      for (let py = Math.ceil((792 - y - height + 3) * scale); py < Math.floor((792 - y - 3) * scale); py++) {
        const start = ((py - cropY) * image.width + Math.ceil((x + 3) * scale) - cropX) * 4;
        const end = start + Math.floor((width - 6) * scale) * 4;
        assert.deepEqual(image.data.subarray(start, end), defaultPixels!.subarray(start, end));
      }
    }
  }
});
