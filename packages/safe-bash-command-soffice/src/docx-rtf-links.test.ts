import assert from "node:assert/strict";
import { docxMetadata } from "./docx-parts.js";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { readDocument } from "safe-bash-command-pandoc";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
function document(uri: string, label = "Read report", tail = "") {
  return createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, text]) => [name, encode(text)])),
    "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="${uri}"/></Relationships>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:hyperlink r:id="link"><w:r><w:rPr><w:b/></w:rPr><w:t>${label}</w:t></w:r>${tail ? `<w:r><w:t xml:space="preserve">${tail}</w:t></w:r>` : ""}</w:hyperlink><w:r><w:t xml:space="preserve"> after.</w:t></w:r></w:p></w:body></w:document>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  return {fs, output: await readFuseFile(fs, "/output/input.rtf")};
}

async function readLinks(output: Uint8Array) {
  // Pandoc's text-only RTF profile rejects section dimensions. Geometry is
  // covered separately; keep every field and run intact for the link assertions.
  const text = new TextDecoder().decode(output).split("\n").filter(line => !line.startsWith("\\sectd")).join("\n");
  const parsed = await readDocument({bytes: encode(text)}, {from: "rtf"}, {});
  return parsed.blocks.flatMap(block => block.t === "Div" ? block.c[1].flatMap(paragraph => paragraph.t === "Para" ? paragraph.c.flatMap(inline => inline.t === "Link" ? [inline.c] : []) : []) : []);
}

for (const route of ["command", "file"] as const) it(`preserves external DOCX hyperlinks and surrounding text (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-hyperlink.docx", import.meta.url)));
  const {output} = await convert(input, route);
  const links = await readLinks(output);
  assert.deepEqual(links.map(link => link[2]), [["https://example.test/report?q=alpha#details", ""]]);
  let visible = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) visible += new TextDecoder().decode(bytes);
  assert.equal(visible.trim(), "BODY marker\nOpen report");
});
it("escapes field quotes, braces and backslashes without changing the visible label", async () => {
  const {output} = await convert(document('https://escape.example/{part}?q=&quot;quoted&quot;&amp;path=back\\slash space', 'Read &quot;{report}&quot; \\ today'), "file");
  let visible = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) visible += new TextDecoder().decode(bytes);
  assert.equal(visible.trim(), 'Before Read "{report}" \\ today after.');
  const targets = (await readLinks(output)).map(link => link[2]);
  assert.deepEqual(targets, [['https://escape.example/{part}?q=%22quoted%22&path=back\\slash space', ""]]);
});
it("streams long hyperlink destinations and labels across storage chunks", async () => {
  const uri = "https://long.example/" + "a".repeat(16363) + "é" + "b".repeat(17000);
  const label = "x".repeat(16383) + "😀é" + "y".repeat(17000);
  const {output} = await convert(document(uri, label), "file");
  const links = await readLinks(output);
  assert.deepEqual(links, [[["", [], []], [{t: "Strong", c: [{t: "Str", c: label}]}], [uri, ""]]]);
});

for (const failure of ["output limit", "cancellation"] as const) it(`leaves hyperlink source and destination unchanged on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing output");
  const input = document(`https://long.example/${"x".repeat(32768)}`);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
  const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 1024} : {},
    inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
  else assert.equal((await operation).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
});

it("keeps differently styled adjacent runs in one hyperlink and ordinary text outside", async () => {
  const {output} = await convert(document("https://example.test/report?q=alpha#details", "Read", " report"), "command");
  assert.deepEqual(await readLinks(output), [[["", [], []], [{t: "Strong", c: [{t: "Str", c: "Read"}]}, {t: "Space"}, {t: "Str", c: "report"}], ["https://example.test/report?q=alpha#details", ""]]]);
  let visible = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) visible += new TextDecoder().decode(bytes);
  assert.equal(visible.trim(), "Before Read report after.");
});
