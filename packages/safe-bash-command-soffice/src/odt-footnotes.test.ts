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
function document(notes = true) {
  const note = (number: number, body: string) => notes ? `<text:note text:note-class="footnote"><text:note-citation>${number}</text:note-citation><text:note-body><text:p>${body}</text:p></text:note-body></text:note>` : "";
  return createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text><text:p>Before${note(1, "FIRST NOTE")}after.</text:p><text:p>Next${note(2, "SECOND NOTE")}paragraph.</text:p>${"<text:p>Filler</text:p>".repeat(65)}<text:p>Later${note(3, "LATER NOTE")}reference.</text:p></office:text></office:body></office:document-content>`)});
}
for (const route of ["command", "file"] as const) test(`ODT footnotes retain references and page-bottom stories (${route})`, async () => {
  const pdf = await convert(document(), route), plain = await convert(document(false), route);
  const first = pdf.getPage(0).evaluateDisplayList().glyphs;
  const body = first.filter(g => g.baselineY > 100);
  assert.ok(body.map(g => g.unicode).join("").startsWith("Before1after.Next2paragraph."));
  const baseline = plain.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(body[0]!.baselineY, baseline[0]!.baselineY);
  assert.equal(body[13]!.baselineY, baseline[12]!.baselineY);
  for (const offset of [6, 17]) {
    assert.ok(body[offset]!.fontSize < body[0]!.fontSize);
    assert.ok(body[offset]!.baselineY > body[offset - 1]!.baselineY);
    assert.equal(body[offset + 1]!.baselineY, body[offset - 1]!.baselineY);
  }
  const bottom = first.filter(g => g.baselineY < 100);
  assert.equal(bottom.map(g => g.unicode).join(""), "1 FIRST NOTE2 SECOND NOTE");
  assert.ok(bottom[0]!.baselineY > bottom.at(-1)!.baselineY);
  const last = pdf.getPage(pdf.pageCount - 1);
  assert.ok(last.evaluateDisplayList().glyphs.filter(g => g.baselineY > 100).map(g => g.unicode).join("").includes("Later3reference."));
  assert.ok(last.extractText().includes("3 LATER NOTE"));
  assert.ok(!pdf.getPage(0).extractText().includes("LATER NOTE"));
});

for (const route of ["command", "file"] as const) test(`ODT supplied footnote keeps body baselines (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-footnote/input.odt", import.meta.url))), route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const body = glyphs.filter(g => g.baselineY > 100), note = glyphs.filter(g => g.baselineY < 100);
  assert.equal(body.map(g => g.unicode).join(""), "Before 1after.Second body paragraph.");
  assert.equal(note.map(g => g.unicode).join(""), "1 FOOTNOTE MARKER");
  assert.ok(Math.abs(body[0]!.baselineY - body[14]!.baselineY - 13.8) < 0.001);
  assert.ok(body[7]!.fontSize < body[0]!.fontSize);
  assert.ok(body[7]!.baselineY > body[0]!.baselineY);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`ODT footnote preserves source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(), previous = encode("previous PDF");
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
  const reason = new Error("cancel ODT footnote");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
  error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
