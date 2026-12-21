import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(selection: string, header?: string, display = true) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" ${selection === "inherited" ? 'style:parent-style-name="Parent"' : selection === "explicit" ? 'style:master-page-name="Selected"' : ""}/><style:style style:name="SecondPage" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">ROUNDTRIP marker</text:p><text:p text:style-name="SecondPage">SECOND page</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:master-styles>${(selection === "default" ? ["Selected", "Other"] : ["Other", "Selected"]).map(name => `<style:master-page style:name="${name}">${name === "Other" ? '<style:header><text:p>WRONG HEADER</text:p></style:header>' : header === undefined ? "" : `<style:header style:display="${display}"><text:p>${header}</text:p></style:header>`}</style:master-page>`).join("")}</office:master-styles></office:document-styles>`)
  });
}
async function text(bytes: Uint8Array) {
  let result = "";
  for await (const part of renderRtf(toByteSource(bytes), {format: "text", signal: new AbortController().signal})) result += new TextDecoder().decode(part);
  return result.trim();
}
async function inspect(bytes: Uint8Array) {
  const headers: string[] = [];
  let depth = 0, start = -1, headerDepth = 0, pages = 1, tableStart = -1;
  let tables = "";
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") depth++;
    if (token.kind === "control" && (token.name === "fonttbl" || token.name === "colortbl")) tableStart = token.offset - 1;
    if (token.kind === "control" && token.name === "header") {
      assert.equal(depth, 2, "ordinary header is a document-level destination");
      start = token.offset + "\\header".length; headerDepth = depth;
    }
    if (token.kind === "control" && token.name === "page") pages++;
    if (token.kind === "close") {
      if (depth === 2 && tableStart >= 0) {
        tables += new TextDecoder().decode(bytes.subarray(tableStart, token.offset + 1));
        tableStart = -1;
      }
      if (depth === headerDepth) {
        headers.push(await text(encode("{\\rtf1\\ansi\\uc1" + tables + " " + new TextDecoder().decode(bytes.subarray(start, token.offset)) + "}")));
        headerDepth = 0;
      }
      depth--;
    }
  }
  assert.equal(depth, 0);
  return {headers, pages, body: await text(bytes)};
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
    return inspect(await readFuseFile(fs, "/input.rtf"));
  } finally { await fs.destroy(); }
}
{
  it(`retains the supplied ODT header in its own RTF story (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-header.odt", import.meta.url)));
    assert.deepEqual(await convert(input, "command"), {headers: ["HEADER preserved"], pages: 1, body: "ROUNDTRIP marker"});
  });
  for (const selection of ["default", "explicit", "inherited"]) it(`keeps the ${selection} header across two RTF pages (command)`, async () => {
    const header = "Héader &amp; {保留} \\ <text:span>🙂</text:span><text:line-break/>Second line";
    const result = await convert(document(selection, header), "command");
    assert.deepEqual(result.headers, ["Héader & {保留} \\ 🙂\nSecond line"]);
    assert.equal(result.pages, 2);
    assert.equal(result.body, (await convert(document(selection), "command")).body);
    assert.ok(result.body.includes("ROUNDTRIP marker"));
    assert.ok(result.body.includes("SECOND page"));
  });
  for (const mode of ["absent", "hidden", "no-styles"] as const) it(`omits a ${mode} header without borrowing another master (command)`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(document("explicit", mode === "absent" ? undefined : "Hidden", false)));
    if (mode === "no-styles") delete entries["styles.xml"];
    const result = await convert(createStoredZipArchive(entries), "command");
    assert.deepEqual(result.headers, []);
    assert.ok(!result.body.includes("HEADER"));
  });
}
for (const mode of ["cancel", "output-limit", "header-limit"] as const) it(`preserves source and destination on ODT header RTF ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel header conversion");
  const source = document("inherited", mode === "header-limit" ? "large header ".repeat(3000) : "HEADER preserved"), previous = encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", source); await writeFuseFile(fs, "/input.rtf", previous);
    const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (mode === "header-limit") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally { await fs.destroy(); }
});
