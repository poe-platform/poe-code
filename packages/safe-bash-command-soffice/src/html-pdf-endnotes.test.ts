import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {dictGet, PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/html-pdf-endnotes/expected.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/html-pdf-endnotes/${name}.html`, import.meta.url)));
const args = ["--headless", "--convert-to", "pdf", "/input.html"];

async function convert(source: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const fs = createMemoryFuseFileSystem(), original = source.slice(), files = new Map([["/input.html", source]]);
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.html", source);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    if (route === "sync" || route === "async") return PdfDocument.load(files.get("/input.pdf")!);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

function check(pdf: PdfDocument, expected: typeof reference.cases[number]) {
  assert.equal(pdf.pageCount, expected.pages.length);
  for (const [index, recorded] of expected.pages.entries()) {
    const page = pdf.getPage(index), {glyphs, annotations} = page.evaluateDisplayList();
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), recorded.text.replaceAll("\n", ""));
    if (expected.name === "endnote-ordinary-links") {
      // Name on a hyperlink is not a Writer bookmark; these targets are unresolved.
      assert.equal(dictGet(page.dict, "Annots"), undefined);
      assert.ok(glyphs.some(glyph => glyph.unicode === "i" && glyph.color.b > 0));
    }
    else assert.equal(annotations.length, 0, "endnote markers are not ordinary hyperlinks");
    if (index > 0) {
      assert.ok(Math.abs(page.height - glyphs[0]!.baselineY - recorded.firstBaselineFromTop) < 0.1,
        `endnote baseline: ${page.height - glyphs[0]!.baselineY} versus ${recorded.firstBaselineFromTop}`);
      assert.ok(Math.abs(page.height - glyphs.at(-1)!.baselineY - recorded.lastBaselineFromTop) < 0.1,
        "paired notes retain their paragraph spacing");
    }
  }
}

for (const expected of reference.cases) test(`HTML PDF endnotes match recorded Writer placement: ${expected.name}`, async () => {
  const source = input(expected.name);
  assert.equal(createHash("sha256").update(source).digest("hex"), expected.inputSHA256);
  check(await convert(source, "sync"), expected);
});

test("ordinary endnote-like links with explicit IDs retain internal destinations", async () => {
  const source = new TextDecoder().decode(input("endnote-ordinary-links")).replaceAll("name=", "id=");
  const pdf = await convert(encode(source), "sync"), page = pdf.getPage(0);
  assert.equal(pdf.pageCount, 1);
  const links = pdf.cos.resolveArray(dictGet(page.dict, "Annots"))!.items;
  assert.equal(links.length, 2);
  for (const link of links) {
    const destination = pdf.cos.resolveArray(dictGet(pdf.cos.resolveDict(link)!, "Dest"));
    assert.equal(pdf.cos.resolveDict(destination?.items[0]), page.dict);
  }
});

for (const route of ["async", "file", "command"] as const) test(`HTML PDF endnotes retain document-end placement through ${route}`, async () => {
  check(await convert(input("endnote-pair"), route), reference.cases.find(value => value.name === "endnote-pair")!);
});

test("HTML PDF endnotes keep reference order when note sections are reversed", async () => {
  const source = new TextDecoder().decode(input("endnote-pair"));
  const first = source.indexOf('<div id="sdendnote1">'), second = source.indexOf('<div id="sdendnote2">'), end = source.indexOf("</body>");
  const reversed = source.slice(0, first) + source.slice(second, end) + source.slice(first, second) + source.slice(end);
  check(await convert(encode(reversed), "sync"), reference.cases.find(value => value.name === "endnote-pair")!);
});

test("HTML PDF endnotes follow the whole body and paginate long note stories", async () => {
  const source = new TextDecoder().decode(input("endnote-plain"))
    .replace("<div id=", '<p style="page-break-before:always">Last body page.</p><div id=')
    .replace("Before Base after", Array.from({length: 60}, (_, index) => `Note line ${index}.`).join("</p><p>"));
  const pdf = await convert(encode(source), "sync");
  assert.ok(pdf.pageCount > 3);
  assert.ok(pdf.getPage(1).extractText().includes("Last body page."));
  for (let index = 0; index < 2; index++) assert.ok(!pdf.getPage(index).extractText().includes("Note line"));
  assert.ok(pdf.getPage(2).extractText().includes("Note line 0."));
  assert.ok(pdf.getPage(pdf.pageCount - 1).extractText().includes("Note line 59."));
});

test("HTML PDF keeps footnotes and endnotes in their own areas with independent numbering", async () => {
  const pdf = await convert(encode('<p>Foot<a class="sdfootnoteanc" name="sdfootnote42anc" href="#sdfootnote42sym">1</a>' +
    ' and end<a class="sdendnoteanc" name="sdendnote7anc" href="#sdendnote7sym">i</a>.</p>' +
    '<div id="sdendnote7"><p><a class="sdendnotesym" name="sdendnote7sym" href="#sdendnote7anc">i</a>Endnote payload.</p></div>' +
    '<div id="sdfootnote42"><p><a class="sdfootnotesym" name="sdfootnote42sym" href="#sdfootnote42anc">1</a>Footnote payload.</p></div>'), "sync");
  assert.equal(pdf.pageCount, 2);
  const body = pdf.getPage(0), notes = pdf.getPage(1);
  assert.equal(body.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Foot1 and endi.1Footnote payload.");
  assert.equal(notes.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "iEndnote payload.");
  assert.ok(body.height - body.evaluateDisplayList().glyphs.at(-1)!.baselineY > 700);
  assert.ok(notes.height - notes.evaluateDisplayList().glyphs[0]!.baselineY < 100);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`HTML PDF endnote output stays atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = input("endnote-pair"), saved = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.html", source); await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(runSofficeFileCli(args, {
      filesystem: failure === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: failure === "input limit" ? {maxInputBytes: source.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
