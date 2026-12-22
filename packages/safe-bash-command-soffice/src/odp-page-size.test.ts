import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function presentation(slides: readonly {master: string; text: string}[], width = "10in") {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.presentation"),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style></office:automatic-styles><office:body><office:presentation>${slides.map(({master, text}, index) => `<draw:page draw:name="Slide${index + 1}" draw:master-page-name="${master}">${text ? `<draw:frame draw:style-name="Neutral"><draw:text-box><text:p>${text}</text:p></draw:text-box></draw:frame>` : ""}</draw:page>`).join("")}</office:presentation></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="portrait"><style:page-layout-properties fo:page-width="5in" fo:page-height="7in" style:print-orientation="portrait"/></style:page-layout><style:page-layout style:name="landscape"><style:page-layout-properties fo:page-width="${width}" fo:page-height="7.5in" style:print-orientation="landscape"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Portrait" style:page-layout-name="portrait"/><style:master-page style:name="Landscape" style:page-layout-name="landscape"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "sync" | "async", previous?: Uint8Array) {
  if (route === "sync" || route === "async") {
    const original = input.slice(), files = new Map([["/input.odp", input]]);
    if (previous) files.set("/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.deepEqual(files.get("/input.odp"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.odp", "/input.pdf"]);
    return {result, diagnostic: result.stderr, output: files.get("/input.pdf")!};
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    if (previous) await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return {result, diagnostic, output: await readFuseFile(fs, "/input.pdf")};
  } finally { await fs.destroy(); }
}

for (const route of ["sync", "async", "command"] as const) {
  it(`preserves the attached 10 by 7.5 inch ODP slide (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odp-slide-size.odp", import.meta.url)));
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  });
  for (const [master, size] of [["Landscape", [720, 540]], ["Portrait", [360, 504]]] as const)
    it(`selects the named ${master} master instead of the first layout (${route})`, async () => {
      const {result, diagnostic, output} = await convert(presentation([{master, text: "Slide marker"}]), route);
      assert.equal(result.exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(output);
      assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [size]);
      assert.equal(pdf.extractText().trim(), "Slide marker");
    });
  for (const middle of ["Portrait marker", ""]) it(`preserves each master size across landscape, ${middle ? "portrait" : "blank portrait"}, landscape slides (${route})`, async () => {
    const {result, diagnostic, output} = await convert(presentation([
      {master: "Landscape", text: "Landscape marker"}, {master: "Portrait", text: middle}, {master: "Landscape", text: "Landscape marker"}
    ]), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pages = PdfDocument.load(output).extractPages();
    assert.deepEqual(pages.map(page => [page.width, page.height]), [[720, 540], [360, 504], [720, 540]]);
    assert.deepEqual(pages.map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).join("\n").trim()), ["Landscape marker", middle, "Landscape marker"]);
  });
  it(`retains different sizes on entirely blank slides (${route})`, async () => {
    const {result, diagnostic, output} = await convert(presentation([
      {master: "Portrait", text: ""}, {master: "Landscape", text: ""}, {master: "Portrait", text: ""}
    ]), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[360, 504], [720, 540], [360, 504]]);
    assert.equal(pdf.extractText().trim(), "");
  });
  it(`ignores dimensions of an unused master (${route})`, async () => {
    const {result, diagnostic, output} = await convert(presentation([{master: "Portrait", text: "Portrait marker"}], "-10in"), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[360, 504]]);
    assert.equal(pdf.extractText().trim(), "Portrait marker");
  });
  it(`keeps existing output when a selected slide dimension is invalid (${route})`, async () => {
    const previous = new TextEncoder().encode("previous output");
    const {result, output} = await convert(presentation([{master: "Landscape", text: "Slide marker"}], "-10in"), route, previous);
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(output, previous);
  });
}
