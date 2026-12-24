import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createPdftoppmCommand, runPdftoppmCli } from "./index.js";

// Geometry from veraPDF corpus PDF_UA-1/7.2 Text/7.2-t03-fail-a.pdf.
const rows = [735.25, 718.55, 701.95, 685.25, 668.65];
const columns = [56.7, 306, 555.3];

it.each([72, 144])("retains all eight table borders at %s DPI in every thin-line mode", async dpi => {
  const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
  page.setRawContentStream([
    "1 .8 .6 rg 56.7 668.6 498.6 66.7 re f /Artifact BMC 0 G .1 w 1 j",
    ...rows.map(y => `q 1 0 0 1 56.65 ${y} cm 0 0 m 498.7 0 l S Q`),
    ...columns.map(x => `q 1 0 0 1 ${x} 735.3 cm 0 0 m 0 -66.7 l S Q`),
    "EMC",
  ].join("\n"));
  page.drawText("Table caption", { x: 57, y: 650, size: 12 });
  const input = doc.save(), scale = dpi / 72;
  let defaultPixels: Uint8Array | undefined;
  for (const mode of [undefined, "none", "solid", "shape"] as const) {
    const flags = mode ? ["-thinlinemode", mode] : [];
    const args = ["-png", "-r", String(dpi), "-singlefile", "-x", String(48 * scale), "-y", String(48 * scale), "-W", String(512 * scale), "-H", String(104 * scale), ...flags, "/in.pdf", "/out"];
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    const argumentValues = createCommandArguments(args);
    const result = await createPdftoppmCommand().execute({
      command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    expect(result.exitCode).toBe(0);
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    const files = new Map([["/in.pdf", input]]);
    expect((await runPdftoppmCli(args, files)).exitCode).toBe(0);
    const buffered = decodePng(files.get("/out.png")!).data;
    assert.equal(buffered.length, image.data.length);
    assert.equal(buffered.findIndex((value, index) => value !== image.data[index]), -1, `pixel mismatch: ${dpi} ${mode}`);
    if (!mode) defaultPixels = image.data;
    if (mode === "none") assert.deepEqual(image.data, defaultPixels);
    const caption = image.data.subarray(87 * scale * image.width * 4, 97 * scale * image.width * 4);
    if (defaultPixels) assert.deepEqual(caption, defaultPixels.subarray(87 * scale * image.width * 4, 97 * scale * image.width * 4));
    const red = (x: number, y: number) => image.data[((y - 48 * scale) * image.width + x - 48 * scale) * 4]!;
    for (const y of rows) {
      const row = Math.floor((792 - y) * scale);
      for (const x of [100, 255, 400, 520]) {
        if (!mode || mode === "none") expect(red(x * scale, Math.round((792 - y - .05) * scale))).toBe(0);
        expect(Math.min(...[row - 1, row, row + 1].map(at => red(x * scale, at))), `${mode}: horizontal ${y}`).toBeLessThan(255);
      }
    }
    for (const x of columns) {
      const column = Math.floor(x * scale);
      for (const y of [710, 727]) {
        if (!mode || mode === "none") expect(red(Math.round((x - .05) * scale), (792 - y) * scale)).toBe(0);
        expect(Math.min(...[column - 1, column, column + 1].map(at => red(at, (792 - y) * scale))), `${mode}: vertical ${x}`).toBeLessThan(255);
      }
    }
    const fill = ((792 - 710 - 48) * scale * image.width + (200 - 48) * scale) * 4;
    expect(Array.from(image.data.subarray(fill, fill + 4))).toEqual([255, 204, 153, 255]);
    expect(image.data.subarray(87 * scale * image.width * 4, 97 * scale * image.width * 4).some(value => value === 0)).toBe(true);
  }
});
