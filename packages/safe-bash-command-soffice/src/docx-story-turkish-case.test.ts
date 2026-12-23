import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import measurements from "./fixtures/docx-story-turkish-case/metrics.json" with {type: "json"};
import {DocxStoryContent, renderDocxStory} from "./docx-stories.js";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const source = "i ı I İ ";
// Recorded LibreOffice WASM 24.8.8.0: Turkish dotted I, 80% lowercase glyphs;
// Azerbaijani keeps the English mapping in this build.
const cases = [
  {properties: '<w:smallCaps/><w:lang w:val="tr-TR"/>', expected: "İ I I İ ", small: true},
  {properties: '<w:smallCaps/><w:lang w:val="en-US"/>', expected: "I I I İ ", small: true},
  {properties: '<w:smallCaps/><w:lang w:val="az-Latn-AZ"/>', expected: "I I I İ ", small: true},
  {properties: '<w:smallCaps w:val="off"/><w:lang w:val="tr-TR"/>', expected: source, small: false},
  {properties: '<w:rStyle w:val="Derived"/>', expected: "İ I I İ ", small: true},
  {properties: '<w:rStyle w:val="Derived"/><w:lang w:val="en-US"/>', expected: "I I I İ ", small: true},
  {properties: '<w:rStyle w:val="Derived"/><w:smallCaps w:val="off"/>', expected: source, small: false},
  {properties: '<w:smallCaps/>', paragraph: '<w:pStyle w:val="Turkish"/>', expected: "İ I I İ ", small: true},
  {properties: '<w:smallCaps/><w:lang w:val="en-US"/>', paragraph: '<w:pStyle w:val="Turkish"/>', expected: "I I I İ ", small: true}
];
const run = (text: string, properties = "", size = 20) => `<w:r><w:rPr><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(literal: boolean, defaultTurkish = false, mode = "smallCaps", kind = "header") {
  const tests = defaultTurkish ? [{properties: '<w:smallCaps/>', expected: "İ I I İ ", small: true, paragraph: ""}] : cases;
  const paragraphs = tests.map(test => {
    const content = literal ? [...test.expected.repeat(2)].map((char, i) => run(char, "", mode === "smallCaps" && test.small && (i % source.length === 0 || i % source.length === 2) ? 16 : 20)).join("")
      : run(source.repeat(2), test.properties.replaceAll("smallCaps", mode));
    return `<w:p><w:pPr>${test.paragraph ?? ""}</w:pPr>${run("before ", "", 12)}${content}${run("tail", "<w:b/>", 12)}</w:p><w:p>${run("next i ı I İ", "", 12)}</w:p>`;
  }).join("");
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body i ı I İ")}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="4500" w:h="30000"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": new TextEncoder().encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": new TextEncoder().encode(`<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${namespace}">${paragraphs}</w:${kind === "header" ? "hdr" : "ftr"}>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="${defaultTurkish ? "tr-TR" : "en-US"}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:lang w:val="tr-TR"/><w:${mode}/></w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Turkish"><w:rPr><w:lang w:val="tr-TR"/></w:rPr></w:style></w:styles>`)
  });
}
async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "buffered" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load((route === "sync" || route === "buffered") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
for (const route of ["command", "buffered", "sync"]) for (const kind of ["header", "footer"]) for (const mode of ["caps", "smallCaps"]) {
  it(`${route} preserves Turkish ${mode} in ${kind}, overrides, sizes and wrapping`, async () => {
    const actual = await convert(document(false, false, mode, kind), route);
    const expected = await convert(document(true, false, mode, kind), route);
    assert.equal(actual.extractText(), expected.extractText());
    assert.equal(actual.pageCount, expected.pageCount);
    for (let page = 0; page < actual.pageCount; page++) {
      const glyphs = actual.getPage(page).evaluateDisplayList().glyphs;
      const reference = expected.getPage(page).evaluateDisplayList().glyphs;
      assert.equal(glyphs.length, reference.length);
      for (const [index, glyph] of glyphs.entries()) {
        const target = reference[index]!;
        assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color], [target.unicode, target.fontName, target.fontSize, target.color]);
        // Splitting the literal reference into one run per glyph rounds each
        // origin separately. Use the recorded fixture tolerances below.
        assert.ok(Math.abs(glyph.matrix[4] - target.matrix[4]) < 0.2, `glyph ${index} x`);
        assert.ok(Math.abs(glyph.baselineY - target.baselineY) < 0.05, `glyph ${index} baseline`);
      }
    }
  });
}

for (const kind of ["header", "footer"] as const)
for (const failure of ["none", "storage limit", "cancel publication"] as const)
it(`${kind} language preserves bounded storage and atomic output: ${failure}`, async () => {
  // Force backing-store IO beyond both published and current retained caches.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(document(false, true, "smallCaps", kind))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
  fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
  fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded caller backing reads"); return read(...args); };
  fs.write = async (...args) => {
    if (scratch.has(args[1])) {
      assert.ok(args[3].length <= 16384, "bounded caller backing writes");
      if (++writes === 8 && failure === "storage limit") throw stopped;
    }
    return write(...args);
  };
  fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
    for await (const bytes of chunks) {
      largest = Math.max(largest, bytes.length);
      if (failure === "cancel publication") controller.abort(stopped);
      yield bytes;
    }
  })(), options);
  const operation = () => runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
    stdout: {async write() {}}, stderr: {async write() {}}});
  if (failure === "none") {
    assert.equal((await operation()).exitCode, 0);
    assert.ok(largest > 0 && largest <= 16384);
    fs.read = read;
    assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("").includes("İ I I İ"));
  } else await assert.rejects(operation, (error: unknown) => error === stopped);
  fs.read = read;
  assert.ok(created > 0); assert.equal(closed, created);
  if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  await fs.destroy();
});

// Recorded actual LibreOffice WASM 24.8.8, converter 2.7.2.
for (const sample of measurements) it(`matches recorded Turkish story case: ${sample.name}`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-story-turkish-case/${sample.name}.docx`, import.meta.url))), "command");
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const story = glyphs.filter(g => sample.name.includes("-header-") ? g.baselineY > 722 : g.baselineY < 72);
  assert.equal(story.map(g => g.unicode).join(""), sample.glyphs.map(g => g.text).join(""));
  for (const [i, expected] of sample.glyphs.entries()) {
    const actual = story[i]!;
    assert.ok(Math.abs(actual.fontSize - expected.size) < 0.001);
    assert.ok(Math.abs(actual.matrix[4] - expected.x) < 0.2);
    assert.ok(Math.abs(792 - actual.baselineY - expected.y) < 0.05);
  }
  assert.equal(glyphs.filter(g => !story.includes(g)).map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
});

it("keeps adjacent story runs with different case languages separate", () => {
  const story = new DocxStoryContent(300, 500);
  story.add("i", {caps: true, turkishCase: true});
  story.add("i", {caps: true, turkishCase: false});
  story.endLine();
  const lines = renderDocxStory(story.parts, 300, 500, 1, 1);
  assert.equal(lines.flatMap(line => line.runs.flatMap(run => "text" in run ? run.text : [])).join(""), "İI");
});
