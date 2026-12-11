import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const sample = new Uint8Array(await readFile(new URL("./fixtures/odt-size.odt", import.meta.url)));
function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Large" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="Italic" style:family="text"><style:text-properties fo:font-style="italic" fo:font-size="10.5pt"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
async function convert(input: Uint8Array, route: "command" | "file", filter = "rtf") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", filter, "--outdir", "/output", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return {fs, output: await readFuseFile(fs, "/output/input.rtf")};
}
for (const route of ["command", "file"] as const) for (const filter of ["rtf", "rtf:Rich Text Format"]) {
  it(`exports the supplied ODT marker at 24pt (${route}, ${filter})`, async () => {
    const {fs, output} = await convert(sample, route, filter);
    assert.ok(new TextDecoder().decode(output).startsWith("{\\rtf1"));
    const result = await runSofficeFileCli(["--convert-to", "pdf", "--outdir", "/output", "/output/input.rtf"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const glyphs = (await PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"))).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "ODT marker");
    assert.ok(glyphs.every(g => g.fontSize === 24));
  });
}
it("preserves paragraph boundaries, Unicode, escaped text and nested styled runs", async () => {
  const input = document('<text:p text:style-name="Large">First café 中文 😀 {braces} \\ slash</text:p><text:p><text:span text:style-name="Bold">Bold<text:span text:style-name="Italic"> italic</text:span> bold</text:span> normal<text:tab/>tab<text:line-break/>line</text:p><text:p>Last</text:p>');
  const {output} = await convert(input, "command");
  let html = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "html", signal: new AbortController().signal})) html += new TextDecoder().decode(bytes);
  for (const value of ["First café 中文 😀 {braces} \\ slash", "<strong>", "<em>", "italic", "normal", ">Last</span></p>", "font-size:24pt", "font-size:10.5pt", "normal&#9;tab", "<br>"])
    assert.ok(html.includes(value), `${value}: ${html}`);
  assert.equal(html.split("<p>").length - 1, 3);
});
it("retains Unicode across storage chunks", async () => {
  const text = "a".repeat(16383) + "😀é" + "b".repeat(16384);
  const {output} = await convert(document(`<text:p>${text}</text:p>`), "file");
  let actual = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) actual += new TextDecoder().decode(bytes);
  assert.equal(actual.trim(), text);
});
for (const failure of ["output limit", "cancellation"] as const) it(`preserves ODT source and existing RTF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing output");
  await writeFuseFile(fs, "/input.odt", sample); await writeFuseFile(fs, "/input.rtf", previous);
  const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
    inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), sample);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
});
