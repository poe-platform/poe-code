import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand } from "./command.js";

// Recorded millimetre dimensions from Qt 4.8 QPrinter's qt_paperSizes:
// https://github.com/qt/qt/blob/4.8/src/gui/painting/qprinter.cpp#L89-L120
const paperSizes = {
  A0: [841, 1189], A1: [594, 841], A2: [420, 594], A3: [297, 420],
  A4: [210, 297], A5: [148, 210], A6: [105, 148], A7: [74, 105],
  A8: [52, 74], A9: [37, 52],
  B0: [1000, 1414], B1: [707, 1000], B2: [500, 707], B3: [353, 500],
  B4: [250, 353], B5: [176, 250], B6: [125, 176], B7: [88, 125],
  B8: [62, 88], B9: [33, 62], B10: [31, 44],
  C5E: [163, 229], Comm10E: [105, 241], DLE: [110, 220],
  Executive: [190.5, 254], Folio: [210, 330], Ledger: [431.8, 279.4],
  Legal: [215.9, 355.6], Letter: [215.9, 279.4], Tabloid: [279.4, 431.8],
} as const;

async function render(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("previous destination");
  await writeFuseFile(fs, "/out.pdf", original);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createWkhtmltopdfCommand().execute({
    command: "wkhtmltopdf", env: {}, args: ["-q", ...args, "-", "/out.pdf"],
    fs, cwd: "/", signal: new AbortController().signal,
    stdin: toByteSource("<p>Paper</p>"),
    stdout: { async write(bytes) { stdout.push(bytes); } },
    stderr: { async write(bytes) { stderr.push(bytes); } },
  });
  assert.deepEqual(stdout, []);
  const bytes = await readFuseFile(fs, "/out.pdf");
  if (result.exitCode) assert.deepEqual(bytes, original);
  return { result, bytes, stderr: Buffer.concat(stderr).toString() };
}

for (const [name, [widthMm, heightMm]] of Object.entries(paperSizes)) {
  test(`${name} produces its Qt paper dimensions instead of falling back to A4`, async () => {
    const { result, bytes, stderr } = await render(["--page-size", name]);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const doc = PdfDocument.load(bytes);
    assert.equal(doc.pageCount, 1);
    const [x, y, width, height] = doc.getPage(0).getMediaBox();
    assert.deepEqual([x, y], [0, 0]);
    assert.ok(Math.abs(width - widthMm * 72 / 25.4) < 0.01, `${name}: width ${width}`);
    assert.ok(Math.abs(height - heightMm * 72 / 25.4) < 0.01, `${name}: height ${height}`);
    assert.equal(doc.getPage(0).extractText().trim(), "Paper");
  });
}

for (const [args, expected] of [
  [["-s", "a0", "-O", "Landscape"], [3370.39, 2383.94]],
  [["-s", "Folio", "--page-width", "100pt"], [100, 935.43]],
  [["-s", "A0", "--page-width", "100pt", "--page-height", "200pt", "-O", "Landscape"], [200, 100]],
  [[], [595.28, 841.89]],
] as const) {
  test(`page dimensions respect ${args.join(" ") || "default A4"}`, async () => {
    const { result, bytes, stderr } = await render([...args]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(PdfDocument.load(bytes).getPage(0).getMediaBox(), [0, 0, ...expected]);
  });
}

test("unknown page sizes fail without replacing the destination", async () => {
  const { result, stderr } = await render(["--page-size", "A10"]);
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("INVALID_VALUE"));
});
