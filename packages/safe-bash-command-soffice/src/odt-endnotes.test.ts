import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"];
  let stderr = "";
  const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams}) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
}
function document(notes = true, filler = 0) {
  const note = (marker: string, body: string, kind = "endnote") => notes ? `<text:note text:note-class="${kind}"><text:note-citation>${marker}</text:note-citation><text:note-body><text:p>${body}</text:p></text:note-body></text:note>` : "";
  return createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text><text:p>Before${note("i", "FIRST ENDNOTE")}after.</text:p><text:p>Ordinary body paragraph.</text:p>${"<text:p>Filler</text:p>".repeat(filler)}<text:p>Next${note("ii", "SECOND ENDNOTE")}paragraph.</text:p><text:p>Foot${note("1", "FOOTNOTE", "footnote")}reference.</text:p></office:text></office:body></office:document-content>`)});
}
for (const route of ["command", "file"] as const) test(`ODT endnotes follow the body with raised references (${route})`, async () => {
  const pdf = await convert(document(), route), plain = await convert(document(false), route);
  assert.equal(pdf.pageCount, 2);
  const first = pdf.getPage(0).evaluateDisplayList().glyphs;
  const body = first.filter(g => g.baselineY > 100);
  assert.ok(body.map(g => g.unicode).join("").startsWith("Beforeiafter.Ordinary body paragraph.Nextiiparagraph."));
  const baseline = plain.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(body[13]!.baselineY, baseline[12]!.baselineY);
  const marker = body[6]!;
  assert.ok(marker.fontSize < body[0]!.fontSize);
  assert.ok(marker.baselineY > body[0]!.baselineY);
  assert.equal(body[7]!.baselineY, body[0]!.baselineY);
  assert.ok(pdf.getPage(0).extractText().includes("FOOTNOTE"));
  assert.equal(first.filter(g => g.baselineY < 100).map(g => g.unicode).join(""), "1FOOTNOTE");
  assert.ok(!pdf.getPage(0).extractText().includes("ENDNOTE"));
  const last = pdf.getPage(1).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
  assert.ok(last.includes("iFIRST ENDNOTE"), last);
  assert.ok(last.includes("iiSECOND ENDNOTE"), last);
  assert.ok(last.indexOf("FIRST") < last.indexOf("SECOND"));
  assert.ok(!last.includes("FOOTNOTE"));
});
test("ODT endnotes start after every body page", async () => {
  const pdf = await convert(document(true, 65), "command");
  assert.equal(pdf.pageCount, 3);
  assert.ok(pdf.getPage(1).evaluateDisplayList().glyphs.map(g => g.unicode).join("").includes("Nextiiparagraph."));
  assert.ok(!pdf.getPage(1).extractText().includes("ENDNOTE"));
  assert.ok(pdf.getPage(2).evaluateDisplayList().glyphs.map(g => g.unicode).join("").includes("iiSECOND ENDNOTE"));
});

for (const route of ["command", "file"] as const) test(`ODT supplied endnote preserves body layout (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-endnotes/odt-note-endnote.odt", import.meta.url)));
  const plainInput = new Uint8Array(await readFile(new URL("./fixtures/odt-endnotes/odt-note-plain.odt", import.meta.url)));
  const pdf = await convert(input, route), plain = await convert(plainInput, route);
  assert.equal(pdf.pageCount, 2);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const plainGlyphs = plain.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before iafter.Second body paragraph.");
  assert.equal(glyphs[14]!.baselineY, plainGlyphs[13]!.baselineY);
  assert.ok(glyphs[7]!.fontSize < glyphs[6]!.fontSize);
  assert.ok(glyphs[7]!.baselineY > glyphs[6]!.baselineY);
  assert.equal(pdf.getPage(1).extractText(), "iENDNOTE MARKER");
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`ODT endnote preserves source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(), previous = encode("previous PDF");
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
  const reason = new Error("cancel ODT endnote");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
  error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

// Recorded LibreOffice WASM controls: 2 cm story origin, 12 pt sans / 18 pt serif labels.
for (const route of ["command", "file"] as const) for (const control of ["two", "later", "serif18"] as const) test(`ODT endnote story retains its origin and paragraph label font (${control}, ${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-endnotes/odt-note-next-endnote-${control}.odt`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, control === "later" ? 3 : 2);
  const page = pdf.getPage(pdf.pageCount - 1), glyphs = page.evaluateDisplayList().glyphs;
  const marker = glyphs[0]!, body = glyphs.find(g => g.unicode === "E")!;
  assert.equal(marker.fontSize, control === "serif18" ? 18 : 12);
  assert.equal(marker.fontName, body.fontName);
  assert.ok(Math.abs(body.matrix[4] - (control === "two" ? 59.45 : 73.8)) < 0.15, `body x: ${body.matrix[4]}`);
  assert.ok(Math.abs(marker.matrix[4] - 56.8) < 0.15, `marker x: ${marker.matrix[4]}`);
  assert.ok(Math.abs(marker.baselineY - (792 - (control === "serif18" ? 73.5 : 67.95))) < 0.05, `marker baseline: ${marker.baselineY}`);
  if (control !== "serif18") {
    const second = glyphs.find(g => g.baselineY < marker.baselineY)!;
    assert.ok(Math.abs(second.baselineY - (792 - 81.75)) < 0.05);
    assert.equal(second.fontSize, 12);
    assert.ok(glyphs.map(g => g.unicode).join("").includes("iiENDNOTE SECOND"));
    if (control === "later") {
      const secondBody = glyphs.find(g => g.unicode === "E" && g.baselineY < marker.baselineY)!;
      assert.ok(Math.abs(secondBody.matrix[4] - 73.8) < 0.15);
    }
  }
  assert.ok(!pdf.getPage(0).extractText().includes("ENDNOTE"));
});

for (const control of ["indent36", "two-lines"] as const) test(`ODT endnote paragraph preserves indentation (${control})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-endnotes/odt-note-indent-endnote-${control}.odt`, import.meta.url)));
  const pdf = await convert(input, "command");
  assert.equal(pdf.pageCount, 2);
  const glyphs = pdf.getPage(1).evaluateDisplayList().glyphs;
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - (control === "indent36" ? 78.4 : 56.8)) < 0.15);
  const body = glyphs.find(g => g.unicode === "E")!;
  assert.ok(Math.abs(body.matrix[4] - (control === "indent36" ? 92.8 : 59.45)) < 0.15);
  if (control === "two-lines") {
    const continuation = glyphs.find(g => g.unicode === "S")!;
    assert.ok(Math.abs(continuation.matrix[4] - 56.8) < 0.15);
    assert.ok(Math.abs(continuation.baselineY - (792 - 81.75)) < 0.05);
  }
});

test("ODT endnote continuation retains inherited text margin", async () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:margin-left="36pt" fo:text-indent="-14.4pt"/></style:style><style:style style:name="Note" style:family="paragraph" style:parent-style-name="Base"/></office:automatic-styles><office:body><office:text><text:p>Body<text:note text:note-class="endnote"><text:note-citation>i</text:note-citation><text:note-body><text:p text:style-name="Note">FIRST<text:line-break/>CONTINUATION</text:p></text:note-body></text:note></text:p></office:text></office:body></office:document-content>`)});
  const pdf = await convert(input, "command");
  const glyphs = pdf.getPage(1).evaluateDisplayList().glyphs;
  const first = glyphs.find(g => g.unicode === "F")!, continuation = glyphs.find(g => g.unicode === "C")!;
  assert.ok(Math.abs(first.matrix[4] - glyphs[0]!.matrix[4] - 14.4) < 0.05);
  assert.equal(continuation.matrix[4], first.matrix[4]);
  assert.ok(continuation.baselineY < first.baselineY);
});

// Empty paragraph-properties do not change the shared automatic style identity.
for (const control of ["sans-no-paragraph-properties", "serif-empty-paragraph-properties"] as const)
  test(`ODT endnote defaults follow the shared style parent (${control})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-endnotes/odt-note-indent-endnote-${control}.odt`, import.meta.url)));
    const pdf = await convert(input, "command");
    assert.equal(pdf.pageCount, 2);
    const glyphs = pdf.getPage(1).evaluateDisplayList().glyphs;
    const body = glyphs.find(g => g.unicode === "E")!;
    assert.ok(Math.abs(body.matrix[4] - (control === "sans-no-paragraph-properties" ? 59.45 : 73.8)) < 0.15, `body x: ${body.matrix[4]}`);
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - 56.8) < 0.15);
    assert.equal(glyphs[0]!.fontName, body.fontName);
    assert.equal(body.fontSize, control === "sans-no-paragraph-properties" ? 12 : 18);
  });
