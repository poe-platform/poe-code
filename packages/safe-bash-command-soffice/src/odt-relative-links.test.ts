import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFDocument, PDFArray, PDFDict, PDFHexString, PDFName, PDFString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";

// Recorded Matbee 2.7.2 / LibreOffice WASM plain PDF export, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Its package content base is
// file:///tmp/input/doc.odt/content.xml; rebase that to the actual source.
for (const name of ["links-external", "links"])
for (const directory of ["/", "/documents/project/", "/documents/Project #1%/"])
it(`resolves recorded ODT PDF links in ${directory}${name}.odt`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch link targets");});
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-relative-links/${name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), source = `${directory}${name}.odt`;
  try {
    if (directory !== "/") await mkdirFusePath(fs, directory.slice(0, -1), {recursive: true});
    await writeFuseFile(fs, source, input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: directory, env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", `${name}.odt`]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, `/output/${name}.pdf`);
    const pdf = await PDFDocument.load(output), annotations = pdf.getPage(0).node.Annots()!;
    const uris: string[] = [];
    let internal = 0;
    for (let index = 0; index < annotations.size(); index++) {
      const action = annotations.lookup(index, PDFDict).lookup(PDFName.of("A"), PDFDict);
      if (action.get(PDFName.of("S")) === PDFName.of("GoTo")) {
        assert.equal(action.lookup(PDFName.of("D"), PDFArray).get(0).toString(), pdf.getPage(0).ref.toString());
        internal++;
      } else {
        assert.equal(action.get(PDFName.of("S")), PDFName.of("URI"));
        uris.push(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText());
      }
    }
    const base = `file://${directory.split("/").map(encodeURIComponent).join("/")}`;
    const packageBase = name === "links" ? `${base}links.odt/` : base;
    const parent = name === "links" ? base : directory === "/" ? "file:///" : "file:///documents/";
    assert.deepEqual(uris.sort(), [
      `${packageBase}manual.odt`, `${packageBase}guides/Guide%20One.odt#intro`,
      `${parent}shared/appendix.docx#section-1`, `${packageBase}reports/report.pdf#page=2`,
      "file:///documents/reference.odt#overview", "https://example.test/docs/reference.odt#overview"
    ].sort());
    assert.equal(internal, 1, "retain the Summary bookmark action");
    const display = PdfDocument.load(output);
    assert.equal(display.pageCount, 1);
    assert.equal(display.extractText().split("\n").filter(Boolean).join("\n"),
      "Sibling manual\nNested manual\nShared appendix\nAbsolute reference\nWeb reference\nReport page\nInternal summary\nSummary target");
    assert.deepEqual(await readFuseFile(fs, source), input);
    assert.equal(fetch.mock.callCount(), 0);
  } finally {await fs.destroy();}
});
