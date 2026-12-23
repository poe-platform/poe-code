import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-body-bookmarks/reference.json" with {type: "json"};

for (const route of ["sync", "command"] as const) for (const path of ["/links.docx", "/documents/project/links.docx"])
it(`preserves recorded DOCX body bookmark navigation (${route}, ${path})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch link targets");});
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-body-bookmarks/links.docx", import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const original = input.slice(), files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  if (path.startsWith("/documents/")) {await mkdirFusePath(fs, "/documents"); await mkdirFusePath(fs, "/documents/project");}
  await writeFuseFile(fs, path, input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", path];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
  assert.deepEqual(input, original);
  assert.deepEqual(await readFuseFile(fs, path), original);
  assert.equal(fetch.mock.callCount(), 0);
  const output = route === "sync" ? files.get("/output/links.pdf")! : await readFuseFile(fs, "/output/links.pdf");
  const pdf = await PDFDocument.load(output), display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
  assert.equal(pdf.getPageCount(), 1);
  assert.deepEqual(pdf.getPage(0).getSize(), reference.size);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), reference.text);
  const annotations = pdf.getPage(0).node.Annots()!.asArray().map(ref => pdf.context.lookup(ref, PDFDict));
  const external = annotations.filter(a => a.lookupMaybe(PDFName.of("A"), PDFDict)?.lookup(PDFName.of("S"), PDFName).toString() === "/URI");
  assert.deepEqual(external.map(a => a.lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText()).map(target => new URL(target, `file://${path}`).href).sort(),
    reference.externalTargets.map(target => new URL(target, `file://${path}`).href).sort());
  const internal = annotations.filter(a => !external.includes(a));
  assert.equal(internal.length, 1, "the visible Internal summary label must navigate to Summary target");
  const link = internal[0]!;
  assert.equal(link.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
  const destination = link.has(PDFName.of("Dest")) ? link.lookup(PDFName.of("Dest"), PDFArray)
    : link.lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("D"), PDFArray);
  assert.equal(destination.get(0).toString(), pdf.getPage(reference.link.page).ref.toString());
  assert.equal(destination.get(1).toString(), "/XYZ");
  for (const [index, value] of reference.link.destination.entries())
    assert.ok(Math.abs(destination.lookup(index + 2, PDFNumber).asNumber() - value) < 0.01, `destination ${index}`);
  const rect = link.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
  for (const [index, value] of reference.link.rect.entries()) assert.ok(Math.abs(rect[index]! - value) < 0.01, `link edge ${index}`);
  assert.equal(display.glyphs.filter(g => {
    const x = (g.bbox[0] + g.bbox[2]) / 2, y = (g.bbox[1] + g.bbox[3]) / 2;
    return x > rect[0]! && x < rect[2]! && y > rect[1]! && y < rect[3]!;
  }).map(g => g.unicode).join(""), reference.link.text);
});

for (const route of ["sync", "command"] as const) it(`body bookmarks leave painted content unchanged (${route})`, async () => {
  const source = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-body-bookmarks/links.docx", import.meta.url))));
  const plain = new Map(source);
  plain.set("word/document.xml", new TextEncoder().encode(new TextDecoder().decode(source.get("word/document.xml")!)
    .replace('<w:hyperlink w:anchor="Summary">', "<w:hyperlink>")));
  const displays = [];
  for (const entries of [source, plain]) {
    const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/links.docx", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/links.docx", input);
      const args = ["--convert-to", "pdf", "/links.docx"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/links.pdf")! : await readFuseFile(fs, "/links.pdf"));
      displays.push({...pdf.getPage(0).evaluateDisplayList(), annotations: []});
    } finally {await fs.destroy();}
  }
  assert.deepEqual(displays[0], displays[1], "link metadata must not change glyphs, formatting or page geometry");
});

it("resolves synchronous forward and backward body links across page breaks without reusing flushed bookmarks", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    + '<w:p><w:bookmarkStart w:id="0" w:name="First"/><w:r><w:t>First target. </w:t></w:r>'
    + '<w:hyperlink w:anchor="Second"><w:r><w:t>Forward</w:t></w:r></w:hyperlink>'
    + '<w:r><w:br w:type="page"/></w:r><w:bookmarkStart w:id="1" w:name="Second"/>'
    + '<w:r><w:t>Second target. </w:t></w:r><w:hyperlink w:anchor="First"><w:r><w:t>Back</w:t></w:r></w:hyperlink>'
    + '<w:hyperlink w:anchor="Missing"><w:r><w:t>Unresolved</w:t></w:r></w:hyperlink></w:p>'
    + '</w:body></w:document>')});
  const files = new Map([["/input.docx", input]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 0);
  const output = files.get("/input.pdf")!, pdf = await PDFDocument.load(output), display = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), 2);
  for (const [pageIndex, targetText] of ["Second target", "First target"].entries()) {
    const page = pdf.getPage(pageIndex), annotations = page.node.Annots()!;
    assert.equal(annotations.size(), 1, "unresolved bookmarks do not create a dangling PDF link");
    const destination = annotations.lookup(0, PDFDict).lookup(PDFName.of("Dest"), PDFArray);
    assert.equal(destination.get(0).toString(), pdf.getPage(1 - pageIndex).ref.toString());
    const glyphs = display.getPage(1 - pageIndex).evaluateDisplayList().glyphs;
    const offset = glyphs.map(g => g.unicode).join("").indexOf(targetText);
    assert.ok(offset >= 0);
    assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - glyphs[offset]!.matrix[4]) < 0.2, `${destination.toString()} target ${glyphs[offset]!.matrix[4]}`);
  }
});
