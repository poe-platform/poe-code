import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand } from "./command.js";

async function render(html: string[], args: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("existing destination");
  await writeFuseFile(fs, "/out.pdf", original);
  for (const [i, source] of html.entries()) await writeFuseFile(fs, `/${i}.html`, new TextEncoder().encode(source));
  const errors: string[] = [];
  const result = await createWkhtmltopdfCommand().execute({
    command: "wkhtmltopdf", env: {}, args: ["-q", ...args, ...html.map((_, i) => `/${i}.html`), "/out.pdf"],
    fs, cwd: "/", signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
  });
  const bytes = await readFuseFile(fs, "/out.pdf");
  if (result.exitCode) assert.deepEqual(bytes, original);
  return { result, errors: errors.join(""), bytes };
}

test("A4 page rules preserve selectable text and apply 20mm margins on every page", async () => {
  const labels = Array.from({ length: 100 }, (_, i) => `LINE${i}`);
  const { result, errors, bytes } = await render([`<style>@page { size:A4; margin:20mm }</style><p>${labels.join("<br>")}</p>`]);
  assert.equal(result.exitCode, 0, errors);
  const doc = PdfDocument.load(bytes);
  assert.ok(doc.pageCount > 1);
  const actual: string[] = [];
  for (let i = 0; i < doc.pageCount; i++) {
    const page = doc.getPage(i);
    assert.deepEqual(page.getMediaBox(), [0, 0, 595.28, 841.89]);
    actual.push(...page.extractText().trim().split(/\s+/));
    for (const glyph of page.evaluateDisplayList().glyphs) {
      assert.ok(glyph.bbox[0] >= 20 * 72 / 25.4 - 0.01);
      assert.ok(glyph.bbox[1] >= 20 * 72 / 25.4 - 0.01);
      assert.ok(glyph.bbox[2] <= 595.28 - 20 * 72 / 25.4 + 0.01);
      assert.ok(glyph.bbox[3] <= 841.89 - 20 * 72 / 25.4 + 0.01);
    }
  }
  assert.deepEqual(actual, labels);
});

for (const [size, expected] of [
  ["Letter landscape", [792, 612]], ["portrait A4", [595.28, 841.89]],
  ["200pt 300pt", [200, 300]], ["4in", [288, 288]], ["auto", [595.28, 841.89]],
  ["landscape", [841.89, 595.28]], ["portrait", [595.28, 841.89]],
  ["288px 6pc", [216, 72]], ["2.54cm 25.4mm", [72, 72]],
] as const) {
  test(`page size ${size} determines PDF MediaBox`, async () => {
    const { result, errors, bytes } = await render([`<style>@page{size:${size};margin:0}</style><p>MARKER</p>`]);
    assert.equal(result.exitCode, 0, errors);
    assert.deepEqual(PdfDocument.load(bytes).getPage(0).getMediaBox(), [0, 0, ...expected]);
  });
}

test("page declarations cascade by source order and important, expanding margin shorthands", async () => {
  const { result, errors, bytes } = await render([`<style>@page{size:Letter!important;margin:10pt 20pt 30pt 40pt!important}</style>
    <style>@page{size:A4;margin:0;margin-left:50pt!important;margin-top:60pt!important}</style><div>MARKER</div>`]);
  assert.equal(result.exitCode, 0, errors);
  const page = PdfDocument.load(bytes).getPage(0);
  assert.deepEqual(page.getMediaBox(), [0, 0, 612, 792]);
  const glyph = page.evaluateDisplayList().glyphs[0]!;
  assert.equal(glyph.matrix[4], 50);
  assert.equal(glyph.baselineY, 792 - 60 - 11);
});

for (const [margin, sides] of [
  ["12pt", [12, 12, 12, 12]], ["12pt 24pt", [12, 24, 12, 24]],
  ["12pt 24pt 36pt", [12, 24, 36, 24]], ["12pt 24pt 36pt 48pt", [12, 24, 36, 48]],
] as const) {
  test(`page margin ${margin} matches CLI layout including wrapping and pagination`, async () => {
    const body = `<p>${Array.from({ length: 150 }, (_, i) => `WORD${i}`).join(" ")}</p>`;
    const css = await render([`<style>@page{size:240pt 320pt;margin:${margin}}</style>${body}`]);
    const cli = await render([body], ["--page-width", "240pt", "--page-height", "320pt",
      ...["top", "right", "bottom", "left"].flatMap((side, i) => [`--margin-${side}`, `${sides[i]}pt`])]);
    assert.equal(css.result.exitCode, 0, css.errors);
    assert.equal(cli.result.exitCode, 0, cli.errors);
    const actual = PdfDocument.load(css.bytes);
    const expected = PdfDocument.load(cli.bytes);
    assert.ok(actual.pageCount > 1);
    assert.equal(actual.pageCount, expected.pageCount);
    for (let i = 0; i < actual.pageCount; i++) {
      assert.deepEqual(actual.getPage(i).evaluateDisplayList().glyphs.map(g => [g.unicode, g.bbox]),
        expected.getPage(i).evaluateDisplayList().glyphs.map(g => [g.unicode, g.bbox]));
    }
  });
}

test("page rules stay local to each input through copies, with CLI defaults for other inputs", async () => {
  const { result, errors, bytes } = await render([
    "<style>@page{size:200pt 300pt;margin:20pt}</style><div>FIRST</div>", "<div>SECOND</div>",
  ], ["--copies", "2", "--page-size", "Letter", "--margin-left", "0"]);
  assert.equal(result.exitCode, 0, errors);
  const doc = PdfDocument.load(bytes);
  assert.equal(doc.pageCount, 4);
  for (let i = 0; i < 4; i++) {
    const page = doc.getPage(i);
    const first = page.extractText().includes("FIRST");
    assert.deepEqual(page.getMediaBox(), [0, 0, ...(first ? [200, 300] : [612, 792])]);
    assert.equal(page.evaluateDisplayList().glyphs[0]!.matrix[4], first ? 20 : 0);
  }
});

for (const css of [
  "@page :first{margin:0}", "@page report{size:A4}", "@page{@top-center{content:'title'}}",
  "@page{size:0}", "@page{size:-1pt 200pt}", "@page{size:100%}", "@page{margin:10%}",
  "@page{margin:auto}", "@page{background:red}", "@page{size:100pt;margin:60pt}",
  "@page{margin:-1pt}", "@page{size:portrait portrait}", "@page{margin:1pt 2pt 3pt 4pt 5pt}",
  "@media print{@page{size:A4}}",
]) {
  test(`unsupported or unusable page CSS preserves output: ${css}`, async () => {
    const { result, errors } = await render([`<style>${css}</style><p>MARKER</p>`]);
    assert.equal(result.exitCode, 1);
    assert.match(errors, /UNSUPPORTED_CAPABILITY/);
  });
}
