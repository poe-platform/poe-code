import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";
import recorded from "./fixtures/docx-named-style-boundary.json" with {type: "json"};

function document(sample: typeof recorded[number], split = false, override = false) {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const fonts = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/>';
  const encode = (value: string) => new TextEncoder().encode(value);
  const runs = [sample.text, sample.tail].flatMap((text, index) => (split ? [...text] : [text]).map(text =>
    `<w:r><w:rPr>${sample.bindings[index] ? `<w:rStyle w:val="${sample.bindings[index]}"/>` : ""}${fonts}<w:sz w:val="${sample.size * 2}"/>${sample.kern === null ? "" : `<w:kern w:val="${sample.kern}"/>`}${override ? '<w:b w:val="0"/><w:i w:val="0"/><w:color w:val="000000"/>' : ""}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`)).join("");
  const paragraph = `<w:p><w:pPr>${sample.size === 14 ? '<w:ind w:left="360"/>' : '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:jc w:val="left"/>'}</w:pPr>${runs}</w:p>`;
  const story = sample.location !== "body";
  const properties = override ? '<w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="48"/><w:b/><w:i/><w:color w:val="FF0000"/></w:rPr>' : sample.fontStyle ? `<w:rPr>${fonts}</w:rPr>` : "";
  const entries: Record<string, Uint8Array> = {
    "word/styles.xml": encode(`<w:styles xmlns:w="${ns}"><w:docDefaults><w:rPrDefault>${sample.kern === null ? "" : '<w:rPr><w:kern w:val="2"/></w:rPr>'}</w:rPrDefault></w:docDefaults>${["Effect", "ParityStyle"].map(id => `<w:style w:type="character" w:styleId="${id}"><w:name w:val="${id}"/>${properties}</w:style>`).join("")}<w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Effect"/></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="${ns}" xmlns:r="${rel}"><w:body>${story ? '<w:p/>' : paragraph}<w:sectPr>${story ? `<w:${sample.location}Reference w:type="default" r:id="story"/>` : ""}<w:pgSz w:w="${sample.size === 14 ? 5760 : 12240}" w:h="15840"/><w:pgMar w:top="${sample.size === 14 ? 1440 : 3600}" w:left="${sample.size === 14 ? 1440 : 1080}" w:right="1080" w:bottom="3600" w:header="360" w:footer="360"/></w:sectPr></w:body></w:document>`)
  };
  if (story) {
    const tag = sample.location === "header" ? "hdr" : "ftr";
    entries[`word/${sample.location}1.xml`] = encode(`<w:${tag} xmlns:w="${ns}">${paragraph}</w:${tag}>`);
    entries["word/_rels/document.xml.rels"] = encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${rel}/${sample.location}" Target="${sample.location}1.xml"/></Relationships>`);
  }
  return createStoredZipArchive(entries);
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file") {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    let bytes: Uint8Array;
    if (route === "sync") {
      const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.docx"), original);
      bytes = files.get("/output/input.pdf")!;
    } else {
      await writeFuseFile(fs, "/input.docx", input);
      const read = fs.read.bind(fs), write = fs.write!.bind(fs);
      fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
      fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
      let stderr = "";
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(value) {stderr += new TextDecoder().decode(value);}}})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(value) {stderr += new TextDecoder().decode(value);}}});
      assert.equal(result.exitCode, 0, stderr);
      fs.read = read; fs.write = write;
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
      bytes = await readFuseFile(fs, "/output/input.pdf");
    }
    assert.deepEqual(input, original);
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Source revisions d575c3b3bdcc9778d67ed9906150c8bdf0683a50 (body entry/exit)
// and e8bde24dbfc7b381b115ee5696004d4536f4c9d5 (body/header/footer).
// All glyph origins, fonts, sizes and baselines are from actual WASM PDFs.
for (const route of ["command", "sync"] as const) for (const sample of recorded)
it(`preserves named character-style boundaries ${sample.id} (${route})`, async () => {
  const page = await convert(document(sample), route);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.text + sample.tail);
  assert.equal(page.paths.length, 0);
  for (const [index, glyph] of page.glyphs.entries()) {
    assert.ok(glyph.fontName.endsWith("LiberationSans"));
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001,
      `glyph ${index} ${glyph.unicode}: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(glyph.baselineY - sample.baseline) < 0.0001,
      `baseline ${glyph.baselineY}, expected ${sample.baseline}`);
  }
  assert.deepEqual(await convert(document(sample, true), route), page);
});

for (const location of ["body", "header", "footer"]) for (const route of ["command", "sync"] as const)
it(`preserves direct formatting over inherited character styles in ${location} (${route})`, async () => {
  const sample = recorded.find(row => row.location === location && row.bindings[0] === "Child")!;
  assert.deepEqual(await convert(document(sample, false, true), route), await convert(document(sample), route));
});

it("preserves named character-style boundaries through the file API", async () => {
  const sample = recorded.find(row => row.kern === 2 && row.bindings[1] && !row.bindings[0])!;
  assert.deepEqual(await convert(document(sample), "file"), await convert(document(sample), "command"));
});

for (const route of ["command", "file"] as const) for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps named-style boundary output atomic on ${failure} (${route})`, async t => {
  const sample = recorded.find(row => row.kern === 2 && row.bindings[1] && !row.bindings[0])!;
  const input = document(sample);
  const previous = new TextEncoder().encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel named-style boundary");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let reachedBoundary = false;
    if (failure === "cancel") {
      const append = RetainedPdf.prototype.append;
      let paintedGlyphs = 0;
      t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
        await append.call(this, value);
        if (typeof value === "string" && value.includes(" 14 Tf\n") && ++paintedGlyphs === sample.text.length + 1) {
          reachedBoundary = true; controller.abort(reason);
        }
      });
    }
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits, stdout: {async write() {}}, stderr: {async write() {}}
    }) : createSofficeCommand({limits}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.ok(reachedBoundary);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
