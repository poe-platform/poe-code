import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, decodePng, cosDict, dictSet } from "@poe-code/pdf-ast";
import { createPdftoppmCommand } from "./index.js";

// Bounds measured with Poppler pdftoppm for the same in-memory PDF.
test.each([
  { flags: ["-r", "72"], size: [612, 792], bounds: [25, 92, 225, 192] },
  { flags: ["-scale-to", "256"], size: [198, 256], bounds: [8, 29, 72, 62] },
  { flags: ["-r", "90"], size: [765, 990], bounds: [31, 115, 281, 240] },
])("paints inclusive image edges with $flags", async ({ flags, size, bounds }) => {
  const doc = PdfDocument.create();
  doc.addPage([612, 792]).drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])),
    { x: 25, y: 600, width: 200, height: 100 });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", doc.save());
  const argumentValues = createCommandArguments(["-f", "1", "-l", "1", "-singlefile", "-png", ...flags, "/in.pdf", "/out"]);
  const stderr: Uint8Array[] = [];
  const result = await createPdftoppmCommand().execute({
    command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  expect(result.exitCode).toBe(0);
  expect(stderr).toEqual([]);
  const image = decodePng(await readFuseFile(fs, "/out.png"));
  expect([image.width, image.height]).toEqual(size);
  const [left, top, right, bottom] = bounds as [number, number, number, number];
  const pixel = (x: number, y: number) => Array.from(image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4));
  const middleX = Math.floor((left + right) / 2), middleY = Math.floor((top + bottom) / 2);
  for (const x of [left, middleX, right]) for (const y of [top, middleY, bottom]) {
    expect(pixel(x, y), `pixel ${x},${y}`).toEqual([255, 0, 0, 255]);
  }
  for (const [x, y] of [[left - 1, middleY], [right + 1, middleY], [middleX, top - 1], [middleX, bottom + 1]]) {
    expect(pixel(x!, y!)).toEqual([255, 255, 255, 255]);
  }
});

// Poppler 24.02 paints all 256 × 182 pixels red in both full-bleed cases.
// The inset clip also checks that wholly exterior pixels remain unpainted.
test.each([
  { clip: "", bounds: [0, 0, 255, 181] },
  { clip: "0 0 1190.552 841.89 re W n", bounds: [0, 0, 255, 181] },
  { clip: "100 100 900 600 re W n", bounds: [21, 30, 215, 159] },
])("retains fractional image coverage with clip '$clip'", async ({ clip, bounds }) => {
  const doc = PdfDocument.create(), page = doc.addPage([1190.55, 841.89]);
  const image = doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0]));
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ Im: image.xobjectRef }) }));
  page.setRawContentStream(`q ${clip} 1192.7735883 0 0 843.9624273 -1.1066493 -1.0424797 cm /Im Do Q`);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", doc.save());
  const argumentValues = createCommandArguments(["-f", "1", "-l", "1", "-singlefile", "-scale-to", "256", "-png", "/in.pdf", "/out"]);
  const stderr: Uint8Array[] = [];
  const result = await createPdftoppmCommand().execute({
    command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  expect(result.exitCode).toBe(0);
  expect(stderr).toEqual([]);
  const bitmap = decodePng(await readFuseFile(fs, "/out.png"));
  expect([bitmap.width, bitmap.height]).toEqual([256, 182]);
  const [left, top, right, bottom] = bounds as [number, number, number, number];
  const expected = new Uint8Array(bitmap.data.length).fill(255);
  for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
    const offset = (y * bitmap.width + x) * 4;
    expected[offset + 1] = expected[offset + 2] = 0;
  }
  expect(bitmap.data.findIndex((value, index) => value !== expected[index]), "first differing channel").toBe(-1);
});
