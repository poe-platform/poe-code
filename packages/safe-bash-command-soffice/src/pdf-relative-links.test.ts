import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {posix} from "node:path";
import {it} from "node:test";
import {PDFDocument, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream} from "pdf-lib";
import {parseContentOperators, serializeCosNodeBytes} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/pdf-relative-links/reference.json" with {type: "json"};

function annotations(pdf: PDFDocument) {
  return pdf.getPages().flatMap(page => {
    const entries = page.node.Annots()!;
    return Array.from({length: entries.size()}, (_, index) => {
      const annotation = entries.lookup(index, PDFDict), action = annotation.lookup(PDFName.of("A"), PDFDict);
      return {rect: annotation.lookup(PDFName.of("Rect"))!.toString(),
        uri: action.lookupMaybe(PDFName.of("URI"), PDFString, PDFHexString)?.decodeText(), action: action.toString()};
    });
  });
}

for (const name of ["links.docx", "links.odt", "links-external.odt"])
for (const directory of ["/", "/documents/project/", "/documents/Project #1%/"])
it(`exports recorded relative file links from ${directory}${name}`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch hyperlinks");});
  const input = new Uint8Array(await readFile(new URL(`./fixtures/pdf-relative-links/${name}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), source = `${directory}${name}`;
  try {
    await mkdirFusePath(fs, directory, {recursive: true});
    await writeFuseFile(fs, source, input);
    let baseline: PDFDocument | undefined;
    for (const recorded of reference.cases.filter(row => row.source === name)) {
      assert.equal(createHash("sha256").update(input).digest("hex"), recorded.inputSHA256);
      const relative = recorded.variant === "empty" || recorded.variant === "relative-true";
      const filter = recorded.variant === "plain" ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify(recorded.variant === "empty" ? {} : recorded.variant === "page-range" ? {
        PageRange: {type: "string", value: "1"}
      } : {
        ExportLinksRelativeFsys: {type: "boolean", value: String(relative)}
      })}`;
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: directory, env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", filter, "--outdir", "/output", name]),
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      const pdf = await PDFDocument.load(await readFuseFile(fs, `/output/${posix.parse(name).name}.pdf`));
      baseline ??= pdf;
      const base = directory.split("/").map(encodeURIComponent).join("/");
      const expected = recorded.uris.map(uri => {
        const target = new URL(uri, reference.sourceDirectory);
        // Rebase only the reference renderer's staging paths and package name.
        if (target.pathname.startsWith("/tmp/input/")) target.pathname = base + target.pathname.slice(11).replace("doc.odt/", `${name}/`);
        else if (target.pathname.startsWith("/tmp/shared/")) target.pathname = posix.join(posix.dirname(base.slice(0, -1)), target.pathname.slice(4));
        return relative && target.protocol === "file:"
          ? posix.relative(base, target.pathname) + target.search + target.hash : target.href;
      }).sort();
      assert.deepEqual(annotations(pdf).flatMap(a => a.uri === undefined ? [] : [a.uri]).sort(), expected, recorded.variant);
      assert.deepEqual(annotations(pdf).map(a => a.rect), annotations(baseline).map(a => a.rect));
      assert.deepEqual(annotations(pdf).filter(a => !a.uri), annotations(baseline).filter(a => !a.uri));
      assert.equal(pdf.getPageCount(), baseline.getPageCount());
      assert.deepEqual([pdf.getTitle(), pdf.getAuthor(), pdf.getSubject(), pdf.getKeywords(), pdf.getCreator()],
        [baseline.getTitle(), baseline.getAuthor(), baseline.getSubject(), baseline.getKeywords(), baseline.getCreator()]);
      for (const [index, page] of pdf.getPages().entries()) {
        assert.deepEqual(page.getSize(), baseline.getPage(index).getSize());
        const content = page.node.lookup(PDFName.of("Contents"));
        const control: unknown = baseline.getPage(index).node.lookup(PDFName.of("Contents"));
        assert.ok(content instanceof PDFRawStream && control instanceof PDFRawStream);
        // Empty JSON enables tags; the painting operators still match plain PDF.
        const painting = (stream: PDFRawStream) => [...parseContentOperators(decodePDFRawStream(stream).decode())]
          .filter(command => !["BDC", "BMC", "EMC"].includes(command.operator))
          .map(({operator, operands}) => [operator, operands.map(operand => serializeCosNodeBytes(operand))]);
        assert.deepEqual(painting(content), painting(control));
      }
      assert.deepEqual(await readFuseFile(fs, source), input);
    }
    assert.equal(fetch.mock.callCount(), 0);
  } finally {await fs.destroy();}
});

for (const route of ["file", "bytes"]) it(`exports relative links through the ${route} API with raw booleans`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pdf-relative-links/links.docx", import.meta.url)));
  for (const enabled of [true, false]) {
    const fs = createMemoryFuseFileSystem(), files = new Map([["/documents/project/links.docx", input]]);
    try {
      await mkdirFusePath(fs, "/documents/project", {recursive: true});
      await writeFuseFile(fs, "/documents/project/links.docx", input);
      const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({ExportLinksRelativeFsys: enabled})}`, "--outdir", "/output", "/documents/project/links.docx"];
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}}) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0);
      const pdf = await PDFDocument.load(route === "file" ? await readFuseFile(fs, "/output/links.pdf") : files.get("/output/links.pdf")!);
      assert.ok(annotations(pdf).some(a => a.uri === (enabled ? "../reference.odt#overview" : "file:///documents/reference.odt#overview")));
    } finally {await fs.destroy();}
  }
});

it("uses relative links by default only for empty filter JSON", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pdf-relative-links/links.odt", import.meta.url)));
  for (const [filter, relative] of [["pdf:writer_pdf_Export", false], ["pdf:writer_pdf_Export:{", false],
    ['pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"1"}}', false],
    ['pdf:writer_pdf_Export:{ }', true]] as const) {
    const files = new Map([["/documents/project/links.odt", input]]);
    const result = await runSofficeCli(["--convert-to", filter, "/documents/project/links.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = await PDFDocument.load(files.get("/links.pdf")!);
    assert.ok(annotations(pdf).some(a => a.uri === (relative ? "../reference.odt#overview" : "file:///documents/reference.odt#overview")));
  }
});

it("keeps long file targets, authorities, query strings and fragments intact while converting path extensions", async () => {
  const tail = "x".repeat(16380) + "%20guide.odt?next=keep.odt#intro";
  const pairs = [
    [`file:///documents/project/${tail}`, tail.replace("guide.odt?", "guide.pdf?")],
    ["file:///documents/project-other/guide.odt#intro", "../project-other/guide.pdf#intro"],
    ["file://server/documents/guide.odt#intro", "file://server/documents/guide.pdf#intro"],
    ["https://example.test/guide.odt#intro", "https://example.test/guide.pdf#intro"]
  ];
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text>${pairs.map(([uri], i) => `<text:p><text:a xlink:href="${uri}">Link ${i}</text:a></text:p>`).join("")}</office:text></office:body></office:document-content>`)});
  const files = new Map([["/documents/project/links.odt", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"ExportLinksRelativeFsys":true,"ConvertOOoTargetToPDFTarget":true}', "--outdir", "/output", "/documents/project/links.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(annotations(await PDFDocument.load(files.get("/output/links.pdf")!)).map(a => a.uri), pairs.map(p => p[1]));
});

for (const mode of ["cancel", "output-limit"]) it(`publishes relative-link PDFs atomically on ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pdf-relative-links/links.odt", import.meta.url)));
  const previous = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), failure = new Error("cancel relative link export");
  try {
    await writeFuseFile(fs, "/links.odt", input);
    await writeFuseFile(fs, "/links.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"ExportLinksRelativeFsys":true}', "/links.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/links.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/links.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["links.odt", "links.pdf"]);
  } finally {await fs.destroy();}
});
