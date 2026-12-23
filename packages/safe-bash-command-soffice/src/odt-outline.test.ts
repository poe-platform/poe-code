import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/odt-sync-heading-outline/reference.json" with {type: "json"};

async function outlines(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes), result: {title: string; depth: number; page: number}[] = [];
  const rendered = PdfDocument.load(bytes);
  const offsets = new Map<number, number>();
  const walk = (parent: PDFDict, depth: number) => {
    let previous: PDFRef | undefined;
    for (let ref = parent.get(PDFName.of("First")); ref instanceof PDFRef;) {
      const item = pdf.context.lookup(ref, PDFDict);
      assert.equal(pdf.context.lookup(item.get(PDFName.of("Parent"))), parent);
      assert.equal(item.get(PDFName.of("Prev")), previous);
      const destination = item.lookup(PDFName.of("Dest"), PDFArray);
      const page = pdf.getPages().findIndex(page => page.ref === destination.get(0));
      assert.ok(page >= 0);
      const title = item.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText();
      const glyphs = rendered.getPage(page).evaluateDisplayList().glyphs;
      const start = glyphs.map(glyph => glyph.unicode).join("").indexOf(title, offsets.get(page) ?? 0);
      assert.ok(start >= 0);
      offsets.set(page, start + title.length);
      const top = Math.max(...glyphs.slice(start, start + title.length).map(glyph => glyph.bbox[3]));
      const target = destination.lookup(3, PDFNumber).asNumber();
      assert.ok(target >= top - 0.01, `${title}: bookmark ${target} clips heading top ${top}`);
      assert.ok(target <= top + glyphs[start]!.fontSize / 2, `${title}: bookmark is too far above heading`);
      result.push({title, depth, page});
      if (item.has(PDFName.of("First"))) walk(item, depth + 1);
      previous = ref;
      ref = item.get(PDFName.of("Next"));
    }
    assert.equal(parent.get(PDFName.of("Last")), previous);
    assert.ok(Math.abs(parent.lookup(PDFName.of("Count"), PDFNumber).asNumber()) > 0);
  };
  const root = pdf.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  if (root) walk(root, 0);
  return result;
}

const supplied = new Uint8Array(readFileSync(new URL("./fixtures/odt-navigation-headings.odt", import.meta.url)));
const nested = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo">
<office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles>
<office:body><office:text><text:h text:outline-level="1">Chapter One</text:h><text:p>Plain body</text:p><text:h text:outline-level="2">Section Two</text:h><text:h text:outline-level="3">Detail Three</text:h><text:h text:outline-level="2">Section Two</text:h><text:h text:outline-level="1" text:style-name="Break">Chapter Four</text:h><text:p>Last body</text:p></office:text></office:body></office:document-content>`)});

for (const route of ["sync", "command"] as const) it(`retains recorded ODT heading navigation (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-sync-heading-outline/source.odt", import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSha256);
  const original = input.slice(), displays = [];
  for (const sample of reference.cases) {
    const args = ["--convert-to", sample.format, "/input.odt"];
    let output: Uint8Array;
    if (route === "sync") {
      const files = new Map([["/input.odt", input]]), result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/input.pdf")!;
      assert.deepEqual(files.get("/input.odt"), original);
    } else {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.odt", input);
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: {async write() {}}, stderr: {async write() {}}});
        assert.equal(result.exitCode, 0);
        output = await readFuseFile(fs, "/input.pdf");
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      } finally {await fs.destroy();}
    }
    const actual = await outlines(output);
    // Synchronous page-break import is separate: validate destinations against
    // the rendered headings, without claiming the reference's two-page layout.
    assert.deepEqual(actual.map(({title, depth}) => ({title, depth})), sample.outlines.map(({title, depth}) => ({title, depth})));
    if (route === "command") assert.deepEqual(actual, sample.outlines);
    const pdf = PdfDocument.load(output);
    displays.push(Array.from({length: pdf.getPageCount()}, (_, page) => pdf.getPage(page).evaluateDisplayList()));
  }
  assert.deepEqual(displays[0], displays[1], "bookmark export leaves page painting unchanged");
  assert.deepEqual(input, original);
});

it("keeps synchronous ODT authored hierarchy and ordinary paragraphs distinct", async () => {
  const files = new Map([["/input.odt", nested]]), result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.pdf")!;
  assert.deepEqual((await outlines(output)).map(({title, depth}) => ({title, depth})), [
    {title: "Chapter One", depth: 0}, {title: "Section Two", depth: 1},
    {title: "Detail Three", depth: 2}, {title: "Section Two", depth: 1}, {title: "Chapter Four", depth: 0}
  ]);
  assert.ok(PdfDocument.load(output).getPage(0).extractText().includes("Plain body"));
});

for (const size of [9, 12, 18]) it(`anchors ${size}pt headings after padding, minimum leading and page breaks`, async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo">
<office:automatic-styles><style:style style:name="Heading" style:family="paragraph"><style:text-properties fo:font-size="${size}pt"/><style:paragraph-properties fo:padding="6pt" fo:break-before="page" style:line-height-at-least="30pt"/></style:style></office:automatic-styles>
<office:body><office:text><text:p>Plain body</text:p><text:h text:outline-level="1" text:style-name="Heading">Repeated heading</text:h><text:h text:outline-level="3" text:style-name="Heading">Repeated heading</text:h></office:text></office:body></office:document-content>`)});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await outlines(await readFuseFile(fs, "/input.pdf")), [
      {title: "Repeated heading", depth: 0, page: 1},
      {title: "Repeated heading", depth: 1, page: 2}
    ]);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await fs.destroy();}
});

for (const input of [supplied, nested])
for (const bookmarks of [true, false]) it(`exports ODT heading hierarchy (command, ${input === supplied ? "supplied" : "nested"}, bookmarks=${bookmarks})`, async () => {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", bookmarks ? "pdf" : 'pdf:writer_pdf_Export:{"ExportBookmarks":{"type":"boolean","value":"false"}}', "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/input.pdf");
    const expected = [
      {title: "Chapter One", depth: 0, page: 0},
      {title: "Section Two", depth: 1, page: 0},
      {title: "Detail Three", depth: 2, page: 0},
      ...(input === nested ? [{title: "Section Two", depth: 1, page: 0}] : []),
      {title: "Chapter Four", depth: 0, page: input === nested ? 1 : 0}
    ];
    assert.deepEqual(await outlines(output), bookmarks ? expected : []);
    const pdf = PdfDocument.load(output);
    for (const entry of expected) assert.ok(pdf.getPage(entry.page).extractText().includes(entry.title));
    if (input === nested) assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), [
      ["Chapter One", "Plain body", "Section Two", "Detail Three", "Section Two"], ["Chapter Four", "Last body"]
    ]);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
  } finally {await fs.destroy();}
});

for (const failure of ["output limit", "cancellation"] as const) it(`preserves input and previous output on ODT outline ${failure}`, async () => {
  const input = nested, previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  await fs.destroy();
});
