import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import {renderDocxStory, type DocxStoryPart} from "./docx-stories.js";
import references from "./fixtures/docx-odt-story-conditional/pdf.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.051, `${actual} != ${expected}`);

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: numeric IF changes the PDF story,
// while TXT omits stories. Inputs and reference results are immutable; no live oracle.
for (const reference of references) it(`evaluates story IF for PDF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-conditional/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, reference.pages.length);
    for (const [index, expected] of reference.pages.entries()) {
      const page = pdf.getPage(index);
      assert.deepEqual(page.extractText().trim().split("\n").filter(Boolean).sort(), expected.split("\n").filter(Boolean).sort());
      const first = page.evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "D")!;
      near(first.matrix[4], reference.storyOrigin[0]!);
      near(page.height - first.baselineY, reference.storyOrigin[1]!);
    }
    const files = new Map<string, Uint8Array>([["/source.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.equal(decode(files.get("/source.txt")), "Body page one.\nBody page two.\n");

    // Flip only the condition: neither the stale cache nor either branch changes.
    const entries = readZipArchiveEntries(input);
    for (const [name, bytes] of entries) if (name.startsWith("word/") && name.includes(reference.story) && name.endsWith(".xml")) {
      const xml = decode(bytes);
      entries.set(name, encode(xml.includes("1 &lt; 2") ? xml.replace("1 &lt; 2", "2 &lt; 1") : xml.replace("2 &lt; 1", "1 &lt; 2")));
    }
    files.set("/source.docx", createStoredZipArchive(Object.fromEntries(entries)));
    const flipped = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(flipped.exitCode, 0, flipped.stderr);
    const other = references.find(item => item.story === reference.story && item.name !== reference.name)!;
    const changed = PdfDocument.load(files.get("/source.pdf")!);
    assert.equal(changed.pageCount, other.pages.length);
    for (const [index, expected] of other.pages.entries()) assert.deepEqual(changed.getPage(index).extractText().trim().split("\n").filter(Boolean).sort(), expected.split("\n").filter(Boolean).sort());
  } finally {await fs.destroy();}
});

for (const selected of ["Approved branch", "", "אבג", "Long approved branch that wraps"]) it(`lays out selected story text without changing editable parts: ${selected}`, () => {
  const field: DocxStoryPart<never> = {text: "Old result", conditional: {condition: "-2.5 < +1", whenTrue: selected, whenFalse: "Rejected branch"}, bold: true, size: 12};
  const parts: DocxStoryPart<never>[] = [{alignment: "right"}, {text: "Before "}, field, {text: " After\n", italic: true}];
  const saved = structuredClone(parts);
  const expected: DocxStoryPart<never>[] = [parts[0]!, parts[1]!, {text: selected, bold: true, size: 12}, parts[3]!];
  const render = (values: DocxStoryPart<never>[]) => renderDocxStory(values, 100, 792, 1, 1).map(line => ({
    height: line.height, ascent: line.ascent, runs: line.runs,
    glyphs: line.shaped?.glyphs.map(glyph => ({text: glyph.unicode, x: glyph.x, y: glyph.y, size: glyph.size, advance: glyph.advance}))
  }));
  assert.deepEqual(render(parts), render(expected));
  assert.deepEqual(parts, saved);
});

it("measures conditional branches for right tabs and story table cells", () => {
  const parts: DocxStoryPart<never>[] = [{alignment: "left", tabStops: [{position: 150, alignment: "right"}]},
    {text: "Before\t"}, {text: "Cache", conditional: {condition: "2 < 1", whenTrue: "Wrong", whenFalse: "Selected branch"}, bold: true}, {text: "\n"}];
  const expected: DocxStoryPart<never>[] = [parts[0]!, parts[1]!, {text: "Selected branch", bold: true}, parts[3]!];
  assert.deepEqual(renderDocxStory(parts, 200, 792, 1, 1), renderDocxStory(expected, 200, 792, 1, 1));
  assert.deepEqual(renderDocxStory([{row: [{width: 200, parts}]}], 200, 792, 1, 1),
    renderDocxStory([{row: [{width: 200, parts: expected}]}], 200, 792, 1, 1));
});

it("bounds the selected branch even when the cached story is short", () => {
  const parts: DocxStoryPart<never>[] = [{text: "X", conditional: {condition: "1 < 2", whenTrue: "Long branch ".repeat(15), whenFalse: "X"}}];
  assert.throws(() => renderDocxStory(parts, 50, 30, 1, 1), /does not fit/);
  assert.equal(parts[0] && "text" in parts[0] && parts[0].text, "X");
});
