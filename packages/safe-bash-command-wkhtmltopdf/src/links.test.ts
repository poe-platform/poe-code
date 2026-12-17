import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, dictGet, createStandardFontHandle } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand } from "./command.js";

async function render(html: string, args: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/report.html", new TextEncoder().encode(html));
  const errors: string[] = [];
  const result = await createWkhtmltopdfCommand().execute({
    command: "wkhtmltopdf", env: {}, args: ["-q", ...args, "/report.html", "/out.pdf"],
    fs, cwd: "/", signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("file output must not write stdout"); } },
    stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0, errors.join(""));
  assert.deepEqual(await readFuseFile(fs, "/report.html"), new TextEncoder().encode(html));
  return PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
}

function annotations(doc: PdfDocument, index: number) {
  const page = doc.cos.resolveDict(doc.getPage(index).ref)!;
  return (doc.cos.resolveArray(dictGet(page, "Annots"))?.items ?? []).map(ref => doc.cos.resolveDict(ref)!);
}

for (const [tag, font, size] of [["p", "Helvetica", 11], ["h1", "Helvetica-Bold", 20]] as const) {
  test(`${tag} links follow their own measured text runs`, async () => {
    const doc = await render(`<${tag}>Before <a href="https://one.example/">ONE</a> between <a href="https://two.example/">TWO</a> after</${tag}>`);
    const links = doc.getPage(0).getDisplayList().annotations;
    assert.equal(links.length, 2);
    assert.equal(links[0]!.uri, "https://one.example/");
    assert.equal(links[1]!.uri, "https://two.example/");
    const measure = createStandardFontHandle(font);
    const glyph = doc.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "O")!;
    assert.ok(Math.abs(links[0]!.rect[0] - glyph.bbox[0]) < 0.1);
    assert.ok(Math.abs(links[0]!.rect[2] - links[0]!.rect[0] - measure.widthOfTextAtSize("ONE", size)) < 0.01);
    assert.ok(links[0]!.rect[2] < links[1]!.rect[0]);
  });
}

test("forward fragment links use page destinations, including named anchors and copies", async () => {
  const doc = await render('<p><a href="#target">Go</a> <a href="#legacy">Named</a> <a href="#missing">Missing</a></p><h1 id="target" class="page-break">Target</h1><p><a name="legacy"></a>Named target</p>', ["--copies", "2", "--collate"]);
  assert.equal(doc.pageCount, 4);
  for (const [source, target] of [[0, 1], [2, 3]]) {
    const links = annotations(doc, source!);
    assert.equal(links.length, 2, "unresolved local fragments must not become URI actions");
    for (const link of links) {
      assert.equal(dictGet(link, "A"), undefined);
      const dest = doc.cos.resolveArray(dictGet(link, "Dest"))!;
      const ref = dest.items[0]!;
      assert.equal(ref.kind, "ref");
      assert.ok(ref.kind === "ref");
      assert.equal(ref.objectNumber, doc.getPage(target!).ref.objectNumber);
      assert.equal(ref.generationNumber, doc.getPage(target!).ref.generationNumber);
      const mode = dest.items[1]!;
      assert.ok(mode.kind === "name");
      assert.equal(mode.decoded, "XYZ");
    }
  }
});

for (const option of ["--disable-internal-links", "--disable-external-links"]) {
  test(`${option} controls only its own link category`, async () => {
    const doc = await render('<p id="here"><a href="#here">Local</a> <a href="https://example.com/">Remote</a></p>', [option]);
    const links = annotations(doc, 0);
    assert.equal(links.length, 1);
    assert.equal(Boolean(dictGet(links[0]!, "Dest")), option === "--disable-external-links");
  });
}

for (const keep of [false, true]) {
  test(`relative URLs honor the document base and ${keep ? "keep" : "resolve"} setting`, async () => {
    const doc = await render('<head><base href="https://example.com/reports/"></head><p><a href="../help?q=1#part">Help</a></p>', keep ? ["--keep-relative-links"] : []);
    assert.equal(doc.getPage(0).getDisplayList().annotations[0]!.uri, keep ? "../help?q=1#part" : "https://example.com/help?q=1#part");
  });
}

test("file-relative URLs resolve without loading linked resources", async () => {
  const doc = await render('<p><a href="missing.html">Missing file</a></p>');
  assert.equal(doc.getPage(0).getDisplayList().annotations[0]!.uri, "file:///missing.html");
});

test("wrapped links annotate only lines that contain their text", async () => {
  const doc = await render('<p style="width:60pt">Plain<br><a href="https://example.com/">First Second Third Fourth</a><br>After</p>');
  const links = doc.getPage(0).getDisplayList().annotations;
  assert.ok(links.length > 1);
  const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
  const before = glyphs.find(glyph => glyph.unicode === "P")!;
  const after = glyphs.find(glyph => glyph.unicode === "A")!;
  for (const link of links) {
    assert.ok(link.rect[3] < before.baselineY);
    assert.ok(link.rect[1] > after.baselineY);
    assert.ok(link.rect[2] - link.rect[0] <= 60);
  }
});

test("inline encoded anchors follow automatic page breaks", async () => {
  const doc = await render(`<p><a href="#next%20part">Go</a><br>${"Line<br>".repeat(51)}<span id="next part">TARGET</span></p>`);
  const link = annotations(doc, 0)[0]!;
  const dest = doc.cos.resolveArray(dictGet(link, "Dest"))!;
  const ref = dest.items[0]!;
  assert.ok(ref.kind === "ref");
  assert.equal(ref.objectNumber, doc.getPage(1).ref.objectNumber);
  const y = dest.items[3]!;
  assert.ok(y.kind === "number");
  const target = doc.getPage(1).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "T")!;
  assert.ok(Math.abs(y.value - target.baselineY - 11) < 0.01);
});

test("links between input objects resolve within each uncollated copy", async () => {
  const { renderPdfAstSync } = await import("./pdf-renderer.js");
  const { parseInvocation } = await import("./parser.js");
  const { wkhtmltopdfLimits } = await import("./command.js");
  const job = parseInvocation(["--copies", "2", "--no-collate", "first.html", "second.html", "-"], {});
  const doc = PdfDocument.load(renderPdfAstSync({
    job, cwd: "/reports", limits: wkhtmltopdfLimits, signal: new AbortController().signal,
    inputs: ['<p><a href="second.html#target">Other</a></p>', '<p id="target">Target</p>'].map(html => new TextEncoder().encode(html)),
  }));
  for (const [source, target] of [[0, 2], [1, 3]]) {
    const dest = doc.cos.resolveArray(dictGet(annotations(doc, source!)[0]!, "Dest"))!;
    const ref = dest.items[0]!;
    assert.ok(ref.kind === "ref");
    assert.equal(ref.objectNumber, doc.getPage(target!).ref.objectNumber);
  }
});

test("an empty named anchor does not add a blank paragraph", async () => {
  const plain = await render('<p>Before</p><h1>Target</h1>');
  const anchored = await render('<p>Before</p><a name="target"></a><h1>Target</h1>');
  const y = (doc: PdfDocument) => doc.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "T")!.baselineY;
  assert.equal(y(anchored), y(plain));
});
