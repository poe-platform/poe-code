import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM fixture: 80x40 pixels, displayed at 60x30 points.
const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAV0lEQVR4nO3YwQ0AMAjDQNL9d6ZjRDK+BSKLH9npSGn4dWZ7DKYzmM5gOoPpDKYzmM5gOoPpDKbLTOe5tJvK7rkLG0xnMJ3BdAbTGUxnMJ3BdAbTGUz3AQ05BUysAyVDAAAAAElFTkSuQmCC";
const image = `<img width="80" height="40" src="data:image/png;base64,${png}">`;
const contents = (picture: string) => `<p>Before</p>${picture}<p>After</p>`;
const table = (cell: string) => `<table valign="top"><tr><td>${cell}</td><td>Beside</td></tr></table>`;
const encode = (text: string) => new TextEncoder().encode(text);
const previous = encode("previous PDF");
async function convert(body: string, valid = true) {
  const fs = createMemoryFuseFileSystem(), input = encode(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  await writeFuseFile(fs, "/doc.html", input); await writeFuseFile(fs, "/doc.pdf", previous);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.html"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, valid ? 0 : 1, stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.html", "doc.pdf"]);
  const output = await readFuseFile(fs, "/doc.pdf");
  if (!valid) {assert.deepEqual(output, previous); return;}
  return PdfDocument.load(output);
}
for (const placement of ["body", "cell", "cell paragraph"] as const) it(`preserves embedded PNG pixels, size and order in ${placement}`, async () => {
  const body = contents(placement === "cell paragraph" ? `<p>${image}</p>` : image);
  const pdf = (await convert(placement === "body" ? body : table(body)))!;
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 1);
  const picture = display.images[0]!;
  assert.deepEqual([picture.width, picture.height], [80, 40]);
  assert.deepEqual(picture.matrix.slice(0, 4), [60, 0, 0, 30]);
  // The reference digest is of decoded RGB; PDF display lists expose RGBA.
  const rgb = picture.decodedRgba!.filter((_, index) => index % 4 !== 3);
  assert.equal(createHash("sha256").update(rgb).digest("hex"), "0c1137f9b39d2e51597206946cd094e83843c54df16d058828a6e3112ced5df5");
  const before = display.glyphs[0]!, after = display.glyphs.find(glyph => glyph.unicode === "A")!;
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), placement === "body" ? "BeforeAfter" : "BeforeAfterBeside");
  assert.ok(before.baselineY > picture.matrix[5] + 30);
  assert.ok(after.baselineY < picture.matrix[5]);
  const paintOffset = placement === "body" ? 0.1 : 0;
  assert.ok(Math.abs(before.matrix[4] - picture.matrix[4] - paintOffset) < 0.000001);
  assert.ok(Math.abs(after.matrix[4] - picture.matrix[4] - paintOffset) < 0.000001);
  if (placement !== "body") {
    const beside = display.glyphs[11]!;
    assert.ok(beside.matrix[4] > picture.matrix[4] + 60);
    assert.equal(beside.baselineY, before.baselineY);
  }
});
it("sizes table rows around multiple cell pictures and keeps following content below them", async () => {
  const pdf = (await convert(table(contents(image.repeat(2))) + "<p>Next</p>"))!;
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 2);
  assert.equal(display.images[0]!.matrix[5], display.images[1]!.matrix[5]);
  assert.ok(Math.abs(display.images[1]!.matrix[4] - display.images[0]!.matrix[4] - 60) < 0.001);
  const after = display.glyphs.find(glyph => glyph.unicode === "A")!, next = display.glyphs.find(glyph => glyph.unicode === "N")!;
  assert.ok(after.baselineY < display.images[1]!.matrix[5]);
  assert.ok(next.baselineY < after.baselineY);
});
it("fits wide cell pictures proportionally and places following text below the fitted image", async () => {
  const pdf = (await convert(table(contents(image.replace('width="80" height="40"', 'width="800" height="400"')))))!;
  const display = pdf.getPage(0).evaluateDisplayList(), picture = display.images[0]!;
  const before = display.glyphs[0]!, after = display.glyphs.find(glyph => glyph.unicode === "A")!, beside = display.glyphs[11]!;
  assert.ok(picture.matrix[0] < 600);
  assert.equal(picture.matrix[0], picture.matrix[3] * 2);
  assert.ok(picture.matrix[4] + picture.matrix[0] < beside.matrix[4]);
  assert.ok(before.baselineY > picture.matrix[5] + picture.matrix[3]);
  assert.ok(after.baselineY < picture.matrix[5]);
});
it("keeps cell pictures inline with wrapped text and preserves the next row's columns", async () => {
  const row = `<tr><td>${"Before ".repeat(20)}${image}After</td><td>Beside</td></tr>`;
  const pdf = (await convert(`<table>${row.repeat(2)}</table>`))!;
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 2);
  for (const [index, picture] of display.images.entries()) {
    const before = display.glyphs.filter(glyph => glyph.unicode === "B").slice(index * 21, index * 21 + 20);
    assert.ok(before[0]!.baselineY > before.at(-1)!.baselineY);
    assert.ok(before.at(-1)!.baselineY >= picture.matrix[5]);
    const after = display.glyphs.filter(glyph => glyph.unicode === "A")[index]!;
    assert.equal(after.baselineY, picture.matrix[5]);
    assert.equal(after.matrix[4], picture.matrix[4] + picture.matrix[0]);
  }
});
it("rejects malformed embedded cell images without replacing output", async () => {
  await convert(table(contents('<img src="data:image/png;base64,bm90IFBORw==">')), false);
});
it("keeps external cell images outside the command's authority", async () => {
  const pdf = (await convert(table(contents('<img src="file:///secret.png"><img src="https://example.test/image.png">'))))!;
  assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 0);
});
for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps HTML table conversion atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel table PDF"), input = encode(table(contents(image)));
  await writeFuseFile(fs, "/doc.html", input); await writeFuseFile(fs, "/doc.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.html"], {
    filesystem: {...fs, async read(...args) {const bytes = await fs.read(...args); if (failure === "cancel") controller.abort(reason); return bytes;}}, signal: controller.signal,
    limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.html", "doc.pdf"]);
});
