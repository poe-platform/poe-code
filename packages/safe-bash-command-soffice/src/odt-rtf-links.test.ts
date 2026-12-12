import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { readDocument } from "safe-bash-command-pandoc";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const span = (family: string, size: number, ...children: unknown[]) => ({t: "Span", c: [["", [], [["font-family", family], ["font-size", `${size}pt`]]], children]});
const encode = (value: string) => new TextEncoder().encode(value);
function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return {fs, output: await readFuseFile(fs, "/output/input.rtf")};
}

async function readLinks(output: Uint8Array) {
  // Pandoc's text-only RTF profile rejects section dimensions. Geometry is
  // covered separately; keep every field and run intact for the link assertions.
  const text = new TextDecoder().decode(output).split("\n").filter(line => !line.startsWith("\\sectd")).join("\n");
  const parsed = await readDocument({bytes: encode(text)}, {from: "rtf"}, {});
  const block = parsed.blocks[0];
  assert.ok(block?.t === "Div");
  const paragraph = block.c[1][0];
  assert.ok(paragraph?.t === "Para");
  return paragraph.c.flatMap(inline => inline.t === "Link" ? [inline.c] : []);
}

for (const route of ["command", "file"] as const) it(`preserves external ODT hyperlinks and surrounding text (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-external-link.odt", import.meta.url)));
  const {output} = await convert(input, route);
  const links = await readLinks(output);
  assert.deepEqual(links, [[["", [], []], [span("Arial", 11, {t: "Str", c: "Read"}, {t: "Space"}, {t: "Str", c: "report"})], ["https://example.com/report", ""]]]);
  let visible = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) visible += new TextDecoder().decode(bytes);
  assert.equal(visible.trim(), "Before Read report after.");
});
it("keeps a styled hyperlink together and adjacent destinations separate", async () => {
  const {output} = await convert(document('<text:p>Pré <text:a xlink:href="https://one.example/report"><text:span text:style-name="Bold">Read</text:span> report</text:a><text:a xlink:href="https://two.example/next">Next</text:a> after.</text:p>'), "command");
  const links = await readLinks(output);
  assert.deepEqual(links, [
    [["", [], []], [span("Times New Roman", 12, {t: "Strong", c: [{t: "Str", c: "Read"}]}), span("Times New Roman", 12, {t: "Space"}, {t: "Str", c: "report"})], ["https://one.example/report", ""]],
    [["", [], []], [span("Times New Roman", 12, {t: "Str", c: "Next"})], ["https://two.example/next", ""]]
  ]);
});
it("escapes field quotes, braces and backslashes without changing the visible label", async () => {
  const {output} = await convert(document('<text:p>Before <text:a xlink:href="https://escape.example/{part}?q=&quot;quoted&quot;&amp;path=back\\slash">Read &quot;{report}&quot; \\ today</text:a> after.</text:p>'), "file");
  let visible = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) visible += new TextDecoder().decode(bytes);
  assert.equal(visible.trim(), 'Before Read "{report}" \\ today after.');
  const targets = (await readLinks(output)).map(link => link[2]);
  assert.deepEqual(targets, [['https://escape.example/{part}?q=%22quoted%22&path=back\\slash', ""]]);
});
it("streams long hyperlink destinations and labels across storage chunks", async () => {
  const uri = "https://long.example/" + "a".repeat(16363) + "é" + "b".repeat(17000);
  const label = "x".repeat(16383) + "😀é" + "y".repeat(17000);
  const {output} = await convert(document(`<text:p>Before <text:a xlink:href="${uri}">${label}</text:a> after.</text:p>`), "file");
  const links = await readLinks(output);
  assert.deepEqual(links, [[["", [], []], [span("Times New Roman", 12, {t: "Str", c: label})], [uri, ""]]]);
});

for (const failure of ["output limit", "cancellation"] as const) it(`leaves hyperlink source and destination unchanged on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing output");
  const input = document(`<text:p><text:a xlink:href="https://long.example/${"x".repeat(32768)}">Read report</text:a></text:p>`);
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.rtf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 1024} : {},
    inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
});
