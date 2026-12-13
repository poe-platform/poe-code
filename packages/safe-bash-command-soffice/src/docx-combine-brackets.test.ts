import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-combine-brackets/metrics.json" with {type: "json"};
import fontMeasurements from "./fixtures/docx-combine-brackets/font-metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const brackets = (text: string) => [...text].filter(character => "()[]<>{}".includes(character)).join("");
    assert.equal(brackets(pdf.extractText("raw")), brackets(glyphs.map(glyph => glyph.unicode).join("")),
      "generated brackets remain extractable exactly once");
    return glyphs;
  } finally { await fs.destroy(); }
}
// Glyph vectors recorded from LibreOffice WASM 24.8.8; no reference runtime in tests.
for (const route of ["command", "file", "async", "sync"] as const) for (const sample of [...measurements, ...fontMeasurements]) {
if ((route === "file" || route === "async") && !(sample.name === "combine-brackets-next-body-round" ||
  sample.name === "combine-font-next-footnote-words-times" && "bracket" in sample && sample.bracket === "curly")) continue;
it(`combined character brackets: ${sample.name}${"bracket" in sample ? `-${sample.bracket}` : ""} (${route})`, async () => {
  const directory = "bracket" in sample ? "docx-combine" : "docx-combine-brackets";
  let input: Uint8Array = new Uint8Array(await readFile(new URL(`./fixtures/${directory}/${sample.name}.docx`, import.meta.url)));
  if ("bracket" in sample) {
    const entries = readZipArchiveEntries(input);
    const story = sample.name.split("-")[3]!;
    const part = story === "body" ? "word/document.xml" : `word/${story}s.xml`;
    const xml = new TextDecoder().decode(entries.get(part)!);
    assert.ok(xml.includes('<w:eastAsianLayout w:combine="1"/>'));
    entries.set(part, new TextEncoder().encode(xml.replace('<w:eastAsianLayout w:combine="1"/>',
      `<w:eastAsianLayout w:combine="1" w:combineBrackets="${sample.bracket}"/>`)));
    input = createStoredZipArchive(Object.fromEntries(entries));
  }
  const glyphs = (await convert(input, route)).filter(g => g.unicode.trim());
  const expected = sample.glyphs.filter(g => g.text.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const target = expected[index]!;
    assert.equal(glyph.fontSize, target.size, `glyph ${index} size`);
    assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.35, `glyph ${index} x: ${glyph.matrix[4]} vs ${target.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.15, `glyph ${index} y: ${792 - glyph.baselineY} vs ${target.y}`);
  }
});
}

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const encode = (text: string) => new TextEncoder().encode(text);
function document(kind: "body" | "footnote" | "endnote", text: string, properties = '<w:eastAsianLayout w:combine="1"/>', styles = "", size = 12, family = "Arial", narrow = false) {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const content = `<w:p>${kind === "body" ? "" : `<w:r><w:${kind}Ref/></w:r>`}${run("Before ")}${run(text, properties)}${run(" after")}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${kind === "body" ? content : `<w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="${narrow ? 9200 : 1440}" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`,
    ...(kind === "body" ? {} : {
      "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
      [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1">${content}</w:${kind}></w:${kind}s>`
    })
  }).map(([name, value]) => [name, encode(value)])));
}

for (const [kind, size, family] of [["body", 9, "Arial"], ["footnote", 18, "Times New Roman"], ["endnote", 24, "Courier New"]] as const)
it(`combined ${kind} bracket inheritance, override and reset at ${size}pt ${family}`, async () => {
  const styles = '<w:style w:type="character" w:styleId="Base"><w:rPr><w:eastAsianLayout w:combine="1" w:combineBrackets="round"/><w:b/><w:color w:val="123456"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>';
  for (const route of ["command", "sync"] as const) for (const [direct, pair] of [["", "()"], ['<w:eastAsianLayout w:combine="1" w:combineBrackets="square"/>', "[]"], ['<w:eastAsianLayout w:combine="1" w:combineBrackets="none"/>', ""], ['<w:eastAsianLayout w:combine="0" w:combineBrackets="curly"/>', ""]] as const) {
    const glyphs = await convert(document(kind, "Ab CD", `<w:rStyle w:val="Child"/>${direct}`, styles, size, family), route);
    const brackets = glyphs.filter(g => "()[]<>{}".includes(g.unicode));
    assert.equal(brackets.map(g => g.unicode).join(""), pair);
    const a = glyphs.find(g => g.unicode === "A")!, d = glyphs.find(g => g.unicode === "D")!;
    assert.equal(a.fontSize, direct.includes('combine="0"') ? size : size / 2);
    if (!pair) continue;
    assert.ok(brackets.every(g => g.fontSize === size && g.fontName.includes("Bold")));
    assert.deepEqual(brackets[0]!.color, a.color);
    assert.equal(brackets[0]!.baselineY, brackets[1]!.baselineY);
    assert.ok(brackets[0]!.baselineY < a.baselineY && brackets[0]!.baselineY > d.baselineY);
    assert.ok(brackets[0]!.matrix[4] < a.matrix[4]);
    assert.ok(brackets[1]!.matrix[4] > d.matrix[4]);
    assert.ok(glyphs.find(g => g.unicode === "a")!.matrix[4] > brackets[1]!.matrix[4]);
  }
});

for (const kind of ["body", "footnote", "endnote"] as const)
for (const route of ["command", "sync"] as const)
it(`combined ${kind} brackets keep the outer size around lowercase small caps (${route})`, async () => {
  const glyphs = await convert(document(kind, "ab cd", '<w:smallCaps/><w:eastAsianLayout w:combine="1" w:combineBrackets="round"/>'), route);
  const brackets = glyphs.filter(g => "()".includes(g.unicode));
  assert.equal(brackets.map(g => g.unicode).join(""), "()");
  assert.ok(brackets.every(g => g.fontSize === 12));
  const capitals = glyphs.filter(g => "ACD".includes(g.unicode));
  assert.equal(capitals.length, 3);
  assert.ok(capitals.every(g => Math.abs(g.fontSize - 4.8) < 0.01));
  assert.ok(capitals.every(g => g.matrix[4] > brackets[0]!.matrix[4] && g.matrix[4] < brackets[1]!.matrix[4]));
});

for (const kind of ["body", "footnote", "endnote"] as const)
for (const route of ["command", "sync"] as const)
it(`combined ${kind} brackets stay with both rows when wrapping (${route})`, async () => {
  const glyphs = await convert(document(kind, "Ab CD EF", '<w:eastAsianLayout w:combine="1" w:combineBrackets="angle"/>', "", 12, "Arial", true), route);
  const compact = glyphs.filter(g => g.fontSize === 6 && g.unicode.trim());
  const brackets = glyphs.filter(g => "<>".includes(g.unicode));
  assert.equal(compact.map(g => g.unicode).join(""), "AbCDEF");
  assert.equal(brackets.map(g => g.unicode).join(""), "<>");
  assert.equal(new Set(compact.map(g => g.baselineY)).size, 2);
  assert.equal(brackets[0]!.baselineY, brackets[1]!.baselineY);
  assert.ok(brackets[0]!.baselineY < compact[0]!.baselineY && brackets[0]!.baselineY > compact.at(-1)!.baselineY);
  assert.ok(compact.every(g => g.matrix[4] > brackets[0]!.matrix[4] && g.matrix[4] < brackets[1]!.matrix[4]));
  assert.ok(glyphs.filter(g => g.unicode === "a").at(-1)!.baselineY < brackets[1]!.baselineY);
});
for (const kind of ["body", "footnote", "endnote"] as const)
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`bracketed combined ${kind} retains bounded storage and atomic output: ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(kind, "AVATAR To WA", '<w:eastAsianLayout w:combine="1" w:combineBrackets="curly"/>'), previous = encode("existing PDF");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw new Error("combined text storage failed");
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "none") {
      assert.equal((await operation).exitCode, 0);
      assert.ok(reads > 0 && writes > 0 && published > 0);
      assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).extractText().includes("AVATAR"));
    } else {
      if (failure === "storage") {
        assert.equal((await operation).exitCode, 1);
        assert.ok(stderr.includes("combined text storage failed"));
      } else await assert.rejects(operation, failure === "cancel publication" ? {name: "AbortError"} : /Output byte limit exceeded/);
      if (failure === "cancel publication") assert.ok(published > 0);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const)
it(`adjacent combined portions keep independent brackets and searchable source text (${route})`, async () => {
  const entries = readZipArchiveEntries(document("body", "Ab CD", '<w:eastAsianLayout w:combine="1" w:combineBrackets="round"/>'));
  entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace('Ab CD</w:t>', 'Ab CD</w:t></w:r><w:r><w:rPr><w:eastAsianLayout w:combine="1" w:combineBrackets="square"/></w:rPr><w:t>EF GH</w:t>')));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const glyphs = await convert(input, route);
  assert.equal(glyphs.filter(g => g.unicode.trim()).map(g => g.unicode).join(""), "Before(AbCD)[EFGH]after");
  const a = glyphs.find(g => g.unicode === "A")!, e = glyphs.find(g => g.unicode === "E")!;
  assert.equal(a.baselineY, e.baselineY);
  assert.ok(a.matrix[4] < e.matrix[4]);
  const files = new Map([["/input.docx", input]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 0);
  assert.ok(PdfDocument.load(files.get("/input.pdf")!).extractText("raw").replaceAll("\n", "").includes("(Ab CD)[EF GH]"));
});

for (const scope of ["defaults", "paragraph"] as const)
it(`combined brackets inherit ${scope} properties in retained and buffered conversion`, async () => {
  const styles = scope === "paragraph" ? '<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:eastAsianLayout w:combine="1" w:combineBrackets="curly"/></w:rPr></w:style><w:style w:type="paragraph" w:default="1" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>' : "";
  const entries = readZipArchiveEntries(document("body", "Ab CD", '<w:b w:val="0"/>', styles));
  entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replaceAll('<w:rPr></w:rPr>', '<w:rPr><w:eastAsianLayout w:combine="0"/></w:rPr>')));
  if (scope === "defaults") entries.set("word/styles.xml", encode(new TextDecoder().decode(entries.get("word/styles.xml")).replace('<w:rPr>', '<w:rPr><w:eastAsianLayout w:combine="1" w:combineBrackets="curly"/>')));
  for (const route of ["command", "sync"] as const) {
    const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    assert.equal(glyphs.filter(g => "{}".includes(g.unicode)).map(g => g.unicode).join(""), "{}");
    assert.ok(glyphs.filter(g => "ACD".includes(g.unicode)).every(g => g.fontSize === 6));
    assert.equal(glyphs.find(g => g.unicode === "B")!.fontSize, 12);
  }
});
