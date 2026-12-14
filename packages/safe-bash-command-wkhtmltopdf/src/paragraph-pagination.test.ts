import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, type WkhtmltopdfCommandOptions } from "./command.js";

const labels = Array.from({ length: 100 }, (_, index) => `LINE${String(index).padStart(3, "0")}`);
const paragraph = `<p>${labels.join("<br>")}</p>`;

async function render(html: string, args: string[] = [], options: WkhtmltopdfCommandOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/out.pdf", original);
  const errors: string[] = [];
  try {
    const result = await createWkhtmltopdfCommand(options).execute({
      command: "wkhtmltopdf", env: {}, args: ["-q", ...args, "-", "/out.pdf"],
      fs, cwd: "/", signal, stdin: toByteSource(html),
      stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
    });
    const bytes = await readFuseFile(fs, "/out.pdf");
    if (result.exitCode) assert.deepEqual(bytes, original);
    return { result, errors: errors.join(""), bytes };
  } catch (error) {
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
    throw error;
  }
}

for (const [name, html, count] of [
  ["100 hard-broken lines", paragraph, 2],
  ["short paragraph", `<p>${labels.slice(0, 20).join("<br>")}</p>`, 1],
  ["many paragraphs", labels.map(label => `<p>${label}</p>`).join(""), 3],
  ["soft wrapping", `<p style="width:80pt">${labels.join(" ")}</p>`, 2],
] as const) {
  test(`flowing ${name} preserves ordered selectable text inside A4 margins`, async () => {
    const { result, errors, bytes } = await render(html);
    assert.equal(result.exitCode, 0, errors);
    const doc = PdfDocument.load(bytes);
    assert.equal(doc.pageCount, count);
    const words: string[] = [];
    for (let i = 0; i < doc.pageCount; i++) {
      const page = doc.getPage(i);
      words.push(...page.extractText().trim().split(/\s+/));
      for (const glyph of page.evaluateDisplayList().glyphs) {
        assert.ok(glyph.bbox[1] >= 36, `page ${i}: ${glyph.unicode} at ${glyph.baselineY}`);
        assert.ok(glyph.bbox[3] <= 841.89 - 36);
      }
    }
    assert.deepEqual(words, name === "short paragraph" ? labels.slice(0, 20) : labels);
  });
}

test("a paragraph uses remaining page space before continuing with its next line", async () => {
  const { result, errors, bytes } = await render(`<p>${labels.slice(0, 49).join("<br>")}</p><p>${labels.slice(49).join("<br>")}</p>`);
  assert.equal(result.exitCode, 0, errors);
  const doc = PdfDocument.load(bytes);
  assert.equal(doc.pageCount, 2);
  assert.ok(doc.getPage(0).extractText().includes("LINE049"));
  assert.equal(doc.getPage(1).extractText().trim().split(/\s+/).at(-1), "LINE099");
});

for (const limits of [{ maxPages: 1 }, { maxOutputBytes: 512 }]) {
  test(`paginated paragraphs preserve the destination when exceeding ${JSON.stringify(limits)}`, async () => {
    const { result, errors } = await render(paragraph, [], { limits });
    assert.equal(result.exitCode, 1);
    assert.match(errors, /LIMIT_EXCEEDED/);
  });
}

test("page quotas accept the real page count including copies", async () => {
  const { result, errors, bytes } = await render(paragraph, ["--copies", "2"], { limits: { maxPages: 4 } });
  assert.equal(result.exitCode, 0, errors);
  assert.equal(PdfDocument.load(bytes).pageCount, 4);
});

test("cancellation after rendering starts preserves the previous destination", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel paragraph rendering");
  const doc = PdfDocument.create();
  const addPage = doc.addPage.bind(doc);
  t.mock.method(PdfDocument, "create", () => doc);
  t.mock.method(doc, "addPage", (...args: Parameters<typeof doc.addPage>) => {
    const page = addPage(...args);
    if (doc.pageCount === 2) controller.abort(reason);
    return page;
  });
  await assert.rejects(render(paragraph, [], {}, controller.signal), error => error === reason);
  assert.equal(doc.pageCount, 2);
});

test("mixed inline sizes, colors and links continue within furniture reservations", async () => {
  const html = `<div style="width:150pt;margin-left:10pt;padding:5pt"><p><a href="https://example.com">${labels.map((label, index) => `<span style="font-size:${index % 2 ? 20 : 10}pt;color:${index % 2 ? "red" : "blue"}">${label}</span>`).join("<br>")}</a></p></div>`;
  const { result, errors, bytes } = await render(html, ["--margin-top", "20mm", "--margin-bottom", "20mm", "--header-left", "Header", "--footer-right", "Footer"]);
  assert.equal(result.exitCode, 0, errors);
  const doc = PdfDocument.load(bytes);
  assert.ok(doc.pageCount >= 3);
  const markers: string[] = [];
  for (let i = 0; i < doc.pageCount; i++) {
    const page = doc.getPage(i);
    const display = page.evaluateDisplayList();
    const text = page.extractText();
    assert.ok(text.includes("Header") && text.includes("Footer"));
    markers.push(...text.split(/\s+/).filter(word => word.startsWith("LINE")));
    const starts = display.glyphs.filter(glyph => glyph.unicode === "L");
    assert.ok(starts.length > 0);
    const annotations = page.getDisplayList().annotations;
    assert.ok(annotations.length > 0, `page ${i} must retain its links`);
    for (const glyph of starts) {
      assert.ok(glyph.bbox[1] >= 20 * 72 / 25.4 + 24);
      assert.ok(glyph.bbox[3] <= 841.89 - 20 * 72 / 25.4 - 24);
      assert.ok(glyph.bbox[0] >= 10 * 72 / 25.4 + 15);
      assert.ok(annotations.some(link => link.uri === "https://example.com" && glyph.baselineY >= link.rect[1] && glyph.baselineY <= link.rect[3]));
    }
    for (const link of annotations) {
      assert.ok(link.rect[1] >= 20 * 72 / 25.4 + 24);
      assert.ok(link.rect[3] <= 841.89 - 20 * 72 / 25.4 - 24 + 0.001);
    }
  }
  assert.deepEqual(markers, labels);
  const starts = Array.from({ length: doc.pageCount }, (_, i) => doc.getPage(i).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode === "L")).flat();
  for (const [index, glyph] of starts.entries()) {
    assert.equal(glyph.fontSize, index % 2 ? 20 : 10);
    assert.deepEqual(glyph.color, index % 2 ? { r: 1, g: 0, b: 0 } : { r: 0, g: 0, b: 1 });
  }
});

test("explicit page breaks follow all fragments of a flowing paragraph", async () => {
  const { result, errors, bytes } = await render(`${paragraph}<p style="page-break-before:always">After</p>`);
  assert.equal(result.exitCode, 0, errors);
  const doc = PdfDocument.load(bytes);
  assert.equal(doc.pageCount, 3);
  assert.ok(doc.getPage(1).extractText().includes("LINE099"));
  assert.equal(doc.getPage(2).extractText().trim(), "After");
});

test("empty hard-break lines consume page space before the first visible text", async () => {
  const { result, errors, bytes } = await render(`<p>${"<br>".repeat(60)}After</p>`);
  assert.equal(result.exitCode, 0, errors);
  const doc = PdfDocument.load(bytes);
  assert.equal(doc.pageCount, 2);
  assert.equal(doc.getPage(0).extractText().trim(), "");
  assert.equal(doc.getPage(1).extractText().trim(), "After");
  assert.ok(doc.getPage(1).evaluateDisplayList().glyphs[0]!.baselineY >= 10 * 72 / 25.4);
});

for (const style of ["position:relative", "position:absolute;top:0", "height:100pt", "font-size:1000pt"]) {
  test(`oversized unsplittable paragraphs reject atomically: ${style}`, async () => {
    const { result, errors } = await render(`<div style="${style}">${paragraph}</div>`);
    assert.equal(result.exitCode, 1);
    assert.match(errors, /UNSUPPORTED_CAPABILITY/);
  });
}
