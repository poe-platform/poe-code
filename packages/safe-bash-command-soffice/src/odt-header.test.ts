import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
function document(selection = "default", header = "HEADER preserved", rows = 1) {
  const selected = selection !== "default";
  return createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles>${selected ? `<style:style style:name="Body" style:family="paragraph" ${selection === "inherited" ? 'style:parent-style-name="Parent"' : 'style:master-page-name="Selected"'}/>` : ""}</office:automatic-styles><office:body><office:text>${Array.from({length: rows}, (_, i) => `<text:p${selected ? ' text:style-name="Body"' : ""}>ROUNDTRIP marker ${i}</text:p>`).join("")}</office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:master-styles><style:master-page style:name="Default"><style:header><text:p>${selected ? "WRONG HEADER" : header}</text:p></style:header></style:master-page><style:master-page style:name="Selected">${header ? `<style:header><text:p>${header}</text:p></style:header>` : ""}</style:master-page></office:master-styles></office:document-styles>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  if (previous) await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  return {result, diagnostic, output: await readFuseFile(fs, "/input.pdf")};
}

for (const route of ["command", "file"] as const) {
  it(`retains the attached ODT page header separately from the body (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-images/rich.odt", import.meta.url)));
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output), page = pdf.getPage(0);
    assert.equal(pdf.pageCount, 1);
    assert.ok(page.extractText().includes("HEADER preserved"));
    assert.ok(page.extractText().includes("ROUNDTRIP marker"));
    const lines = pdf.extractPages()[0]!.blocks.flatMap(block => block.lines);
    assert.ok(lines.find(line => line.text === "HEADER preserved")!.bbox[1] > lines.find(line => line.text === "ROUNDTRIP marker")!.bbox[3]);
  });

  for (const selection of ["default", "explicit", "inherited"]) it(`repeats only the ${selection} master-page header above every page (${route})`, async () => {
    const {result, diagnostic, output} = await convert(document(selection, "HEADER &amp; <text:span>preserved</text:span>", 120), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output), body: string[] = [];
    assert.ok(pdf.pageCount >= 3);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), lines = pdf.extractPages()[index]!.blocks.flatMap(block => block.lines), headers = lines.filter(line => line.text === "HEADER & preserved");
      assert.equal(headers.length, 1);
      assert.ok(!page.extractText().includes("WRONG HEADER"));
      for (const line of lines.filter(line => line.text.startsWith("ROUNDTRIP marker"))) {
        assert.ok(headers[0]!.bbox[1] > line.bbox[3]);
        body.push(line.text);
      }
    }
    assert.deepEqual(body, Array.from({length: 120}, (_, i) => `ROUNDTRIP marker ${i}`));
  });

  it(`does not borrow an unselected master page's header (${route})`, async () => {
    const {result, diagnostic, output} = await convert(document("explicit", ""), route);
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(PdfDocument.load(output).extractText().trim(), "ROUNDTRIP marker 0");
  });

  for (const missing of ["styles", "master-pages", "paragraph-style"]) it(`handles absent ODT ${missing} (${route})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(document("explicit")));
    if (missing === "styles") delete entries["styles.xml"];
    else entries["styles.xml"] = new TextEncoder().encode(`<office:document-styles ${namespaces}>${missing === "paragraph-style" ? '<office:master-styles><style:master-page style:name="Default"><style:header><text:p>HEADER preserved</text:p></style:header></style:master-page></office:master-styles>' : ""}</office:document-styles>`);
    entries["content.xml"] = new TextEncoder().encode(`<office:document-content ${namespaces}><office:body><office:text><text:p text:style-name="Missing">ROUNDTRIP marker</text:p></office:text></office:body></office:document-content>`);
    const {result, diagnostic, output} = await convert(createStoredZipArchive(entries), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const text = PdfDocument.load(output).extractText();
    assert.ok(text.includes("ROUNDTRIP marker"));
    assert.equal(text.includes("HEADER preserved"), missing === "paragraph-style");
  });

  it(`preserves the destination when the ODT header exceeds the page bounds (${route})`, async () => {
    const previous = Uint8Array.of(1, 2, 3);
    const {result, output} = await convert(document("default", "large header ".repeat(3000)), route, previous);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(output, previous);
  });

  it(`reserves multiline ODT header space on continuation pages (${route})`, async () => {
    const {result, diagnostic, output} = await convert(document("default", "HEADER<text:line-break/>Second<text:line-break/>Third<text:line-break/>Fourth", 120), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    for (const page of pdf.extractPages()) {
      const lines = page.blocks.flatMap(block => block.lines);
      for (const label of ["HEADER", "Second", "Third", "Fourth"]) assert.equal(lines.filter(line => line.text === label).length, 1);
      const bottom = lines.find(line => line.text === "Fourth")!.bbox[1];
      assert.ok(lines.filter(line => line.text.startsWith("ROUNDTRIP marker")).every(line => line.bbox[3] < bottom));
    }
  });
}

for (const mode of ["cancel", "output-limit"] as const) it(`cleans up retained ODT header conversion on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel header conversion");
  const source = document("inherited", "HEADER preserved", 120), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", source);
  await writeFuseFile(fs, "/input.pdf", previous);
  const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
    inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
});
