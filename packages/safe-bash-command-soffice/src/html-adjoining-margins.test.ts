import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./html-adjoining-margins-cases.json" with {type: "json"};

function inputHtml(after: number, before: number) {
  const common = "font-family:Liberation Serif;font-size:12pt;line-height:12pt";
  return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${common};margin-top:0pt;margin-bottom:${after}pt">A</p>` +
    `<p style="${common};margin-top:${before}pt;margin-bottom:1pt">B</p>` +
    `<p style="${common};margin-top:0pt;margin-bottom:1pt">C</p></body></html>`;
}

function convert(html: string) {
  const input = new TextEncoder().encode(html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  return PdfDocument.load(files.get("/input.pdf")!);
}

function baselines(pdf: PdfDocument) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
  return glyphs.map(glyph => Math.round((page.height - glyph.baselineY) * 100) / 100);
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned reference fonts.
// Compare vertical origins only; the separate horizontal-origin residual is unchanged.
for (const reference of cases) test(`HTML adjoining margins match recorded WASM baselines: ${reference.after}+${reference.before}`, () => {
  const html = inputHtml(reference.after, reference.before);
  assert.equal(createHash("sha256").update(html).digest("hex"), reference.inputSHA256);
  const actual = convert(html), canonical = convert(inputHtml(reference.after + reference.before, 0));
  assert.deepEqual(baselines(actual), reference.baselines);
  assert.deepEqual(actual.getPage(0).evaluateDisplayList(), canonical.getPage(0).evaluateDisplayList());
});

for (const keep of [false, true]) test(`HTML adjoining margins preserve pagination and run formatting (keep-next ${keep})`, () => {
  const source = (after: number, before: number) =>
    '<p style="font-family:Liberation Serif;font-size:12pt;line-height:12pt;margin:0pt;widows:1;orphans:1">' +
    Array.from({length: 51}, (_, i) => `F${i + 1}`).join("<br>") + '</p>' +
    `<p style="margin-top:0pt;margin-bottom:${after}pt;page-break-after:${keep ? "avoid" : "auto"}"><b>A</b></p>` +
    `<p style="margin-top:${before}pt;margin-bottom:1pt"><i>B</i></p><p style="margin:0pt">C</p>`;
  const actual = convert(source(8, 8)), canonical = convert(source(16, 0));
  assert.equal(actual.pageCount, 2);
  assert.equal(actual.pageCount, canonical.pageCount);
  for (let page = 0; page < actual.pageCount; page++)
    assert.deepEqual(actual.getPage(page).evaluateDisplayList(), canonical.getPage(page).evaluateDisplayList());
});

test("soffice command adds HTML margins and preserves input without temporary files", async () => {
  const reference = cases.find(value => value.after === 8 && value.before === 8)!;
  const input = new TextEncoder().encode(inputHtml(reference.after, reference.before));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(baselines(PdfDocument.load(await readFuseFile(fs, "/input.pdf"))), reference.baselines);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
