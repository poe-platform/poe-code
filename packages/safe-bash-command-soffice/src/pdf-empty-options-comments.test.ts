import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Both ordinary comment
// fixtures give these Text annotation counts; fresh workers confirm {}.
// Body layout is stable within each renderer, not equal between renderers.
const cases = [
  ["bare", undefined, 1],
  ["empty JSON", {}, 0],
  ["Quality only", {Quality: {type: "long", value: "90"}}, 1],
  ["explicit true", {ExportNotes: {type: "boolean", value: "true"}}, 1],
  ["explicit false", {ExportNotes: {type: "boolean", value: "false"}}, 0]
] as const;

async function convert(extension: string, source: Uint8Array, options: unknown, route = "command") {
  const path = `/input.${extension}`, output = "/output/input.pdf";
  const args = ["--headless", "--convert-to", options === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "--outdir", "/output", path];
  if (route === "bytes") {
    const files = new Map([[path, source.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get(path), source);
    assert.deepEqual([...files.keys()].sort(), [path, output]);
    return files.get(output)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, path, source);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, path), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${extension}`, "output"]);
    return await readFuseFile(fs, output);
  } finally {await fs.destroy();}
}

for (const [extension, fixture] of [["docx", "docx-note-comment.docx"], ["odt", "odt-comments/odt-note-comment.odt"]] as const) {
  it(`matches recorded ${extension} comment defaults without changing body paint`, async () => {
    const source = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)));
    let control: unknown;
    for (const [name, options, count] of cases) {
      const output = await convert(extension, source, options);
      const pdf = await PDFDocument.load(output), parsed = PdfDocument.load(output);
      assert.equal(pdf.getPageCount(), 1, name);
      const notes = pdf.getPage(0).node.Annots();
      assert.equal(notes?.size() ?? 0, count, name);
      if (count) assert.equal(notes!.lookup(0, PDFDict).lookup(PDFName.of("Subtype"), PDFName).toString(), "/Text", name);
      const display = parsed.getPage(0).evaluateDisplayList({hideAnnotations: true});
      const body = {...display, annotations: [], glyphs: display.glyphs.map(glyph => ({...glyph, mcid: undefined})),
      operations: display.operations?.map(operation => operation.kind === "glyph" ? {...operation, value: {...operation.value, mcid: undefined}} : operation)};
      if (control) assert.deepEqual(body, control, name); else control = body;
      assert.ok(!parsed.extractText().includes("COMMENT"), name);
    }
  });

  for (const route of ["file", "bytes"]) it(`preserves ${extension} empty JSON and explicit true through the ${route} API`, async () => {
    const source = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)));
    for (const [options, count] of [[{}, 0], [{ExportNotes: true}, 1]] as const) {
      const output = await convert(extension, source, options, route);
      const pdf = await PDFDocument.load(output);
      assert.equal(pdf.getPage(0).node.Annots()?.size() ?? 0, count);
    }
  });
}
