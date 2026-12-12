import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(footer: string, body = '<text:p>BODY marker</text:p>', header = "", styles = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Next" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout">${header}${footer}</style:master-page></office:master-styles></office:document-styles>`)
  });
}
async function visible(rtf: string) {
  let text = "";
  for await (const bytes of renderRtf(toByteSource(rtf), {format: "text", signal: new AbortController().signal})) text += new TextDecoder().decode(bytes);
  return text.split("\n").map(line => line.trim()).filter(Boolean);
}
async function inspect(output: Uint8Array, body: string[], footer?: string[]) {
  const rtf = new TextDecoder().decode(output);
  assert.deepEqual(await visible(rtf), body, "footer must not enter the body");
  const start = rtf.indexOf("{\\footer");
  if (!footer) { assert.equal(start, -1); return; }
  assert.ok(start >= 0, "ordinary RTF footer destination is present");
  let depth = 0, end = start;
  for (; end < rtf.length; end++) {
    if (rtf[end] === "\\") { end++; continue; }
    if (rtf[end] === "{") depth++;
    if (rtf[end] === "}" && --depth === 0) break;
  }
  assert.equal(depth, 0);
  assert.deepEqual(await visible(rtf.slice(0, start) + "{" + rtf.slice(start + "{\\footer".length, end) + "}}"), footer);
  assert.equal(rtf.indexOf("{\\footer", end), -1, "one repeating footer story");
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  await mkdirFusePath(fs, "/output");
  await writeFuseFile(fs, "/output/input.rtf", encode("previous output"));
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return readFuseFile(fs, "/output/input.rtf");
}

async function footerRuns(output: Uint8Array) {
  let state = {footer: false, bold: false, font: 0, size: 22};
  const stack: typeof state[] = [], runs: [string, boolean, number, number][] = [];
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind === "open") { stack.push(state); state = {...state}; }
    else if (token.kind === "close") state = stack.pop()!;
    else if (token.kind === "control") {
      if (token.name === "footer") state.footer = true;
      if (token.name === "plain") { state.bold = false; state.font = 0; state.size = 24; }
      if (token.name === "b") state.bold = token.parameter !== 0;
      if (token.name === "f") state.font = token.parameter!;
      if (token.name === "fs") state.size = token.parameter!;
    } else if (token.kind === "byte" && state.footer) {
      runs.push([String.fromCharCode(token.byte), state.bold, state.font, state.size]);
    }
  }
  return runs;
}
for (const route of ["command", "file"] as const) {
  for (const [name, bold] of [["bold11", true], ["arial11", false]] as const) it(`retains supplied ${name} footer weight in RTF (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-${name}.odt`, import.meta.url)));
    const output = await convert(input, route);
    await inspect(output, ["BODY marker"], ["FOOTER marker"]);
    assert.deepEqual(await footerRuns(output), Array.from("FOOTER marker", character => [character, bold, 0, 22]));
  });
  it(`restores nested bold and plain footer runs without changing typography or body (${route})`, async () => {
    const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="11pt"/></style:default-style><style:style style:name="Bold" style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="Normal" style:family="text"><style:text-properties fo:font-weight="normal"/></style:style><style:style style:name="Strong" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>';
    const input = document('<style:footer><text:p text:style-name="Bold">A<text:span text:style-name="Normal">B<text:span text:style-name="Strong">C</text:span>D</text:span>E</text:p><text:p>F</text:p></style:footer>', undefined, "", styles);
    const output = await convert(input, route);
    await inspect(output, ["BODY marker"], ["ABCDE", "F"]);
    assert.deepEqual(await footerRuns(output), Array.from("ABCDEF", (character, i) => [character, i % 2 === 0, 0, 22]));
  });
}
